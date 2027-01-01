import assert from "node:assert/strict";
import test from "node:test";
import loadMujoco from "@mujoco/mujoco";

import { compileRobotToMjcf } from "./compiler.ts";
import { ARM_4DOF_GRIPPER, GRIPPER_GRASP_TEST, MOBILE_MANIPULATOR, ROVER_2WD } from "./fixtures.ts";
import { safeParseRoboticsProject, type RoboticsProject } from "./schema.ts";
import { RobotPhysicsSession, ROBOT_STATE_FLOATS_PER_GRIPPER, type MujocoRuntime } from "./simulation.ts";

const mujoco = await loadMujoco();
const runtime = mujoco as unknown as MujocoRuntime;
const GRASP_KEY = "gripper_lift_carriage_2";

function firstIssues(robot: unknown): string[] {
  const parsed = safeParseRoboticsProject(robot);
  return parsed.success ? [] : parsed.issues.map((issue) => `${issue.path} ${issue.message}`);
}

test("props validate shapes, ids, bounds, and ground contact", () => {
  const withProps = structuredClone(ROVER_2WD) as RoboticsProject;
  withProps.props = [
    { id: "block", shape: "box", size: [0.04, 0.04, 0.04], position: [0.5, 0, 0.02], massKg: 0.1, friction: 0.8 },
    { id: "can", shape: "cylinder", radius: 0.025, height: 0.08, position: [0.6, 0.1, 0.04], material: "aluminum" },
    { id: "ball", shape: "sphere", radius: 0.02, position: [0.6, -0.1, 0.02] },
    { id: "wall", shape: "box", size: [0.02, 0.4, 0.2], position: [0.9, 0, 0.1], fixed: true },
  ];
  assert.deepEqual(firstIssues(withProps), []);

  const floating = structuredClone(withProps);
  floating.props![0]!.position = [0.5, 0, 0.2];
  assert.ok(firstIssues(floating).some((issue) => /\$\.props\[0\]\.position .*ground plane/.test(issue)), firstIssues(floating).join("\n"));

  const duplicate = structuredClone(withProps);
  duplicate.props![1]!.id = "block";
  assert.ok(firstIssues(duplicate).some((issue) => /Duplicate prop id "block"/.test(issue)), firstIssues(duplicate).join("\n"));

  const missingSize = structuredClone(withProps) as unknown as { props: Array<Record<string, unknown>> };
  delete missingSize.props[0]!.size;
  assert.ok(firstIssues(missingSize).some((issue) => /\.size/.test(issue)), firstIssues(missingSize).join("\n"));

  const rotatedCylinder = structuredClone(withProps);
  rotatedCylinder.props![1]!.rotationDeg = [90, 0, 0];
  rotatedCylinder.props![1]!.position = [0.6, 0.1, 0.025];
  assert.deepEqual(firstIssues(rotatedCylinder), []);

  const embedded = structuredClone(rotatedCylinder);
  embedded.props![1]!.position = [0.6, 0.1, 0.04];
  assert.ok(firstIssues(embedded).some((issue) => /ground plane/.test(issue)), firstIssues(embedded).join("\n"));

  const tooMany = structuredClone(withProps);
  tooMany.props = Array.from({ length: 25 }, (_, index) => ({
    id: `p${index}`,
    shape: "sphere" as const,
    radius: 0.01,
    position: [0.5 + index * 0.05, 0.3, 0.01] as [number, number, number],
  }));
  assert.ok(firstIssues(tooMany).some((issue) => /at most 24 props/.test(issue)), firstIssues(tooMany).join("\n"));
});

test("actuated grippers compile physical jaw bodies while static grippers stay rigid", () => {
  const grasp = compileRobotToMjcf(GRIPPER_GRASP_TEST);
  assert.equal(grasp.metadata.grippers.length, 1);
  const gripper = grasp.metadata.grippers[0]!;
  assert.equal(gripper.key, GRASP_KEY);
  assert.equal(gripper.componentId, "servo_jaws");
  assert.ok(gripper.travelMeters > 0.01);
  assert.ok(gripper.jawForceLimitN > 1);
  assert.equal(grasp.metadata.joints.length, 1, "jaw joints stay out of the visible joint list");
  assert.match(grasp.xml, /<body name="gripper_lift_carriage_2_jaw_neg"/);
  assert.match(grasp.xml, /<body name="gripper_lift_carriage_2_jaw_pos"/);
  assert.match(grasp.xml, /type="slide" axis="0 -1 0"[^>]*range="0 0\.015"/);
  assert.match(grasp.xml, /type="slide" axis="0 1 0"[^>]*range="0 0\.015"/);
  assert.match(grasp.xml, /<motor name="motor_gripper_lift_carriage_2_jaw_neg"/);
  assert.match(grasp.xml, /<motor name="motor_gripper_lift_carriage_2_jaw_pos"/);
  // Palm remains on the parent link; jaws are separate bodies (not embedded in it).
  assert.match(grasp.xml, /<geom name="geom_lift_carriage_2_0"/);
  assert.doesNotMatch(grasp.xml, /<geom name="geom_lift_carriage_2_1"/);
  // Keyframe: lift, two open jaws, then the free block pose.
  assert.equal(GRIPPER_GRASP_TEST.props!.length, 1);
  assert.equal(grasp.metadata.props[0]!.qposIndex, 3);
  assert.equal(grasp.metadata.homeQposRad.length, 10);
  assert.equal(grasp.metadata.homeQposRad[1], gripper.travelMeters);
  assert.equal(grasp.metadata.homeQposRad[2], gripper.travelMeters);
  assert.ok(Math.abs(grasp.metadata.homeQposRad[3]! - 0.13) < 1e-9);
  assert.equal(grasp.metadata.homeQposRad[6], 1, "free prop home quaternion is identity");
  assert.equal(grasp.metadata.grippers[0]!.qposIndices[0], 1);
  assert.equal(grasp.metadata.grippers[0]!.actuatorIndices[0], 1);
  assert.equal(grasp.metadata.grippers[0]!.actuatorIndices[1], 2);

  const staticGripper = compileRobotToMjcf(ARM_4DOF_GRIPPER);
  assert.equal(staticGripper.metadata.grippers.length, 0);
  assert.doesNotMatch(staticGripper.xml, /jaw_pos|jaw_neg/);
  // Static gripper keeps palm + two jaws as geoms on the wrist link.
  assert.match(staticGripper.xml, /<geom name="geom_wrist_1_2"/);
});

test("fixed props compile without free joints and free props appear in the keyframe", () => {
  const withWall = structuredClone(ROVER_2WD);
  withWall.props = [
    { id: "wall", shape: "box", size: [0.02, 0.18, 0.12], position: [0.6, 0, 0.06], fixed: true },
  ];
  const compiledWall = compileRobotToMjcf(withWall);
  assert.equal(compiledWall.metadata.props[0]!.fixed, true);
  assert.equal(compiledWall.metadata.props[0]!.qposIndex, null);
  assert.doesNotMatch(compiledWall.xml, /free_prop_wall/);
  assert.match(compiledWall.xml, /<body name="prop_wall"/);
  assert.equal(compiledWall.metadata.homeQposRad.length, 7 + 2, "wall adds no qpos entries");

  const withBlock = structuredClone(GRIPPER_GRASP_TEST);
  withBlock.props!.push({
    id: "can",
    shape: "cylinder",
    radius: 0.02,
    height: 0.05,
    position: [0.3, 0.1, 0.025],
    material: "aluminum",
    rotationDeg: [0, 0, 30],
  });
  const compiled = compileRobotToMjcf(withBlock);
  assert.equal(compiled.metadata.props[1]!.qposIndex, 10);
  assert.equal(compiled.metadata.homeQposRad.length, 17);
  assert.ok(Math.abs(compiled.metadata.homeQposRad[10]! - 0.3) < 1e-9);
  assert.ok(Math.abs(compiled.metadata.homeQposRad[13]! - Math.cos(Math.PI / 12)) < 1e-9, "30 deg yaw quaternion w");
  assert.ok(Math.abs(compiled.metadata.homeQposRad[16]! - Math.sin(Math.PI / 12)) < 1e-9, "30 deg yaw quaternion z");
  assert.ok(compiled.metadata.props[1]!.massKg > 0.0001);
  // Explicit inertia is required because inertiafromgeom is disabled.
  assert.match(compiled.xml, /<body name="prop_can"[^>]*>\s*<freejoint name="free_prop_can"\/>\s*<inertial pos="0 0 0" mass="[\d.]+" diaginertia="[^"]+"\/>/);
});

test("physical gripper jaws close on the block, lift it, and release it", () => {
  const session = new RobotPhysicsSession(runtime, GRIPPER_GRASP_TEST, {
    gripperDrives: { [GRASP_KEY]: { openFraction: 1, enabled: true } },
    drives: { lift: { targetDeg: 0, enabled: true } },
  });
  try {
    const buffer = new Float64Array(ROBOT_STATE_FLOATS_PER_GRIPPER);
    for (let step = 0; step < 200; step += 1) session.step();
    let snapshot = session.getSnapshot();
    assert.ok(Math.abs(snapshot.props.block!.position[2] - 0.015) < 0.002, "block rests on the floor");
    assert.ok(snapshot.grippers[GRASP_KEY]!.openFraction > 0.97, "jaws start open");
    assert.ok(snapshot.contacts > 0);

    // Close jaws: the block stops them before they reach the closed target.
    session.setGripperDrives({ [GRASP_KEY]: { openFraction: 0, enabled: true } });
    for (let step = 0; step < 350; step += 1) session.step();
    snapshot = session.getSnapshot();
    session.writeGripperStateBuffer(buffer);
    assert.equal(buffer.length, ROBOT_STATE_FLOATS_PER_GRIPPER);
    const closedFraction = snapshot.grippers[GRASP_KEY]!.openFraction;
    assert.ok(closedFraction > 0.3 && closedFraction < 0.75, `jaws stop on the 22 mm block (got ${closedFraction.toFixed(3)})`);
    assert.equal(snapshot.grippers[GRASP_KEY]!.targetFraction, 0);
    const closedForce = snapshot.grippers[GRASP_KEY]!.jawForceN;
    assert.ok(closedForce > 1, "jaws apply clamping force");
    const compiled = compileRobotToMjcf(GRIPPER_GRASP_TEST);
    const forceLimit = compiled.metadata.grippers[0]!.jawForceLimitN;
    assert.ok(closedForce > forceLimit * 0.95, `blocked jaws reach pinch force limit (${closedForce.toFixed(2)} / ${forceLimit.toFixed(2)} N)`);
    assert.ok(Math.abs(snapshot.props.block!.position[2] - 0.015) < 0.003, "block stays on the floor while pinched");

    // Lift the carriage; friction carries the block with the jaws.
    session.setTargets({ lift: 0.05 });
    for (let step = 0; step < 700; step += 1) session.step();
    snapshot = session.getSnapshot();
    const liftHeight = snapshot.joints.lift!.positionMeters!;
    assert.ok(liftHeight > 0.03, `lift carriage rises (got ${liftHeight.toFixed(3)} m)`);
    const liftedBlockZ = snapshot.props.block!.position[2];
    assert.ok(liftedBlockZ > 0.04, `block is lifted off the floor (got z=${liftedBlockZ.toFixed(3)} m)`);
    assert.ok(Math.abs(liftedBlockZ - (0.015 + liftHeight)) < 0.01, "block rises with the carriage");
    const stillClosed = snapshot.grippers[GRASP_KEY]!.openFraction;
    assert.ok(stillClosed > 0.3 && stillClosed < 0.75, "jaws stay clamped on the lifted block");
    assert.ok(snapshot.grippers[GRASP_KEY]!.jawForceN > 1, "jaws keep applying force while lifted");

    // Open jaws: the block drops back to the floor and the jaws reach full open.
    session.setGripperDrives({ [GRASP_KEY]: { openFraction: 1, enabled: true } });
    for (let step = 0; step < 900; step += 1) session.step();
    snapshot = session.getSnapshot();
    assert.ok(snapshot.grippers[GRASP_KEY]!.openFraction > 0.97, "jaws open fully after release");
    assert.ok(Math.abs(snapshot.props.block!.position[2] - 0.015) < 0.003, `block falls back to the floor (z=${snapshot.props.block!.position[2].toFixed(4)})`);
  } finally {
    session.dispose();
  }
});

test("disabled gripper drives apply no jaw force and reset restores open jaws and props", () => {
  const session = new RobotPhysicsSession(runtime, GRIPPER_GRASP_TEST, {
    gripperDrives: { [GRASP_KEY]: { openFraction: 0, enabled: true } },
  });
  try {
    for (let step = 0; step < 300; step += 1) session.step();
    let snapshot = session.getSnapshot();
    const clamped = snapshot.grippers[GRASP_KEY]!.openFraction;
    assert.ok(clamped < 0.75);

    session.setGripperDrives({ [GRASP_KEY]: { openFraction: 0, enabled: false } });
    for (let step = 0; step < 20; step += 1) session.step();
    snapshot = session.getSnapshot();
    assert.equal(snapshot.grippers[GRASP_KEY]!.enabled, false);
    assert.equal(snapshot.grippers[GRASP_KEY]!.jawForceN, 0, "disabled jaw motors output zero force");

    // Moving the carriage away and resetting restores home jaws, lift, and prop pose.
    session.setTargets({ lift: 0.06 });
    for (let step = 0; step < 600; step += 1) session.step();
    session.reset(true);
    snapshot = session.getSnapshot();
    assert.ok(Math.abs(snapshot.joints.lift!.positionMeters!) < 0.002);
    assert.ok(snapshot.grippers[GRASP_KEY]!.openFraction > 0.97, "reset reopens the jaws");
    assert.ok(Math.abs(snapshot.props.block!.position[2] - 0.015) < 0.002, "reset restores the prop pose");
  } finally {
    session.dispose();
  }
});

test("mobile manipulator drives, poses its arm, and actuates its physical gripper", () => {
  const parsed = safeParseRoboticsProject(MOBILE_MANIPULATOR);
  assert.equal(parsed.success, true, parsed.success ? "" : parsed.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; "));
  const compiled = compileRobotToMjcf(MOBILE_MANIPULATOR);
  assert.equal(compiled.metadata.mobile, true);
  assert.equal(compiled.metadata.grippers.length, 1);
  assert.equal(compiled.metadata.grippers[0]!.key, "gripper_forearm_1");
  assert.equal(compiled.metadata.homeQposRad.length, 7 + 5 + 2);

  const session = new RobotPhysicsSession(runtime, MOBILE_MANIPULATOR, {
    drives: {
      left_wheel_joint: { targetDeg: 0, targetVelocityDegPerSec: 180, enabled: true },
      right_wheel_joint: { targetDeg: 0, targetVelocityDegPerSec: 180, enabled: true },
      waist: { targetDeg: 25, enabled: true },
      shoulder: { targetDeg: 15, enabled: true },
      elbow: { targetDeg: 70, enabled: true },
    },
    gripperDrives: { gripper_forearm_1: { openFraction: 0, enabled: true } },
  });
  try {
    for (let step = 0; step < 700; step += 1) session.step();
    const snapshot = session.getSnapshot();
    assert.ok(snapshot.bodies.chassis!.position[0] > 0.05, `chassis drives forward (x=${snapshot.bodies.chassis!.position[0].toFixed(3)})`);
    assert.ok(Math.abs(snapshot.bodies.chassis!.position[2]) < 0.04, "chassis stays near floor level");
    assert.ok(snapshot.joints.waist!.angleDeg > 15, `waist follows target (got ${snapshot.joints.waist!.angleDeg.toFixed(1)})`);
    assert.ok(snapshot.joints.shoulder!.angleDeg > 8, `shoulder follows target (got ${snapshot.joints.shoulder!.angleDeg.toFixed(1)})`);
    assert.ok(snapshot.grippers.gripper_forearm_1!.openFraction < 0.2, "gripper jaws close without an obstruction");
    assert.ok(snapshot.contacts > 0);
  } finally {
    session.dispose();
  }
});
