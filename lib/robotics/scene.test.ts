import assert from "node:assert/strict";
import test from "node:test";
import loadMujoco from "@mujoco/mujoco";

import { ARM_3DOF, TWO_ARM_WORKCELL_SCENE } from "./fixtures.ts";
import { compileSceneToMjcf, resolveSceneJointDrives, safeParseRoboticsScene, sceneFromRobot, type RoboticsScene } from "./scene.ts";
import { RobotScenePhysicsSession } from "./scene-simulation.ts";
import { createRoboticsArmDemoProject } from "./demo-project.ts";
import { MultiBoardSimulator } from "../simulator/multi-board.ts";
import type { MujocoRuntime } from "./simulation.ts";

const mujoco = await loadMujoco();
const runtime = mujoco as unknown as MujocoRuntime;

test("scene validation isolates per-robot errors and rejects mobile roots in scenes", () => {
  const valid = safeParseRoboticsScene(TWO_ARM_WORKCELL_SCENE);
  assert.equal(valid.success, true, valid.success ? "" : JSON.stringify(valid.issues));

  const broken = structuredClone(TWO_ARM_WORKCELL_SCENE) as RoboticsScene;
  (broken.robots[1]!.robot.joints[0] as { childLinkId: string }).childLinkId = "missing_link";
  const result = safeParseRoboticsScene(broken);
  assert.equal(result.success, false);
  if (!result.success) {
    assert.ok(result.issues.some((issue) => issue.path.startsWith("$.robots[1].robot")), JSON.stringify(result.issues));
    assert.ok(!result.issues.some((issue) => issue.path.startsWith("$.robots[0]")), "robot 0 errors are isolated from robot 1");
  }

  const mobile = structuredClone(TWO_ARM_WORKCELL_SCENE) as RoboticsScene;
  mobile.robots[0]!.robot.mobile = true;
  const mobileResult = safeParseRoboticsScene(mobile);
  assert.equal(mobileResult.success, false);
  if (!mobileResult.success) {
    assert.ok(mobileResult.issues.some((issue) => /mobile free-root robots/.test(issue.message)), JSON.stringify(mobileResult.issues));
  }

  const migrated = sceneFromRobot(ARM_3DOF);
  assert.equal(migrated.robots.length, 1);
  assert.equal(migrated.robots[0]!.id, "robot1");
  assert.equal(safeParseRoboticsScene(migrated).success, true);
});

test("scene compiler prefixes all names, layers cross-robot contacts and compiles props", () => {
  const compiled = compileSceneToMjcf(TWO_ARM_WORKCELL_SCENE);
  assert.equal(compiled.bodies.length, 8, "two 4-link arms");
  assert.equal(compiled.joints.length, 6, "two 3-joint arms");
  assert.equal(compiled.props.length, 2);
  assert.deepEqual(compiled.joints.map((joint) => joint.key), [
    "robot_left:waist", "robot_left:shoulder", "robot_left:elbow",
    "robot_right:waist", "robot_right:shoulder", "robot_right:elbow",
  ]);
  assert.match(compiled.xml, /<body name="robot_left__link_base" pos="-0\.27 0 0"/);
  assert.match(compiled.xml, /<body name="robot_right__link_base" pos="0\.27 0 0" quat="0 0 0 1"/);
  assert.match(compiled.xml, /<geom name="floor"[^>]*contype="1" conaffinity="38"/);
  assert.match(compiled.xml, /contype="2" conaffinity="37"/);
  assert.match(compiled.xml, /contype="4" conaffinity="35"/);
  assert.match(compiled.xml, /<geom name="scene_geom_prop_target_block"[^>]*contype="32" conaffinity="63"/);
  assert.match(compiled.xml, /<motor name="robot_left__motor_waist" joint="robot_left__joint_waist"/);
  assert.match(compiled.xml, /<freejoint name="free_scene_prop_target_block"\/>/);
  assert.equal(compiled.homeQpos.length, 6 + 7, "six joints plus one free prop pose");
});

test("scene session reaches with both arms and makes robot-prop contacts", () => {
  const session = new RobotScenePhysicsSession(runtime, TWO_ARM_WORKCELL_SCENE);
  try {
    for (let step = 0; step < 300; step += 1) session.step();
    const baseline = session.getSnapshot();
    assert.ok(baseline.contacts >= 2, "robots/props rest on the floor");
    const restBlock = baseline.props.target_block!.position;
    const drives: Record<string, { targetDeg: number; enabled: boolean }> = {};
    for (const id of ["robot_left", "robot_right"]) {
      drives[`${id}:waist`] = { targetDeg: 0, enabled: true };
      drives[`${id}:shoulder`] = { targetDeg: 60, enabled: true };
      drives[`${id}:elbow`] = { targetDeg: 72, enabled: true };
    }
    session.setJointDrives(drives);
    for (let step = 0; step < 1800; step += 1) session.step();
    const reached = session.getSnapshot();
    for (const id of ["robot_left", "robot_right"]) {
      const shoulder = reached.joints[`${id}:shoulder`]!;
      const elbow = reached.joints[`${id}:elbow`]!;
      assert.ok(Math.abs(shoulder.position * 180 / Math.PI - 60) < 10, `${id} shoulder reaches the prop contact region (${(shoulder.position * 180 / Math.PI).toFixed(1)})`);
      assert.ok(Math.abs(elbow.position * 180 / Math.PI - 72) < 10, `${id} elbow reaches the prop contact region (${(elbow.position * 180 / Math.PI).toFixed(1)})`);
    }
    const leftRestX = baseline.bodies["robot_left:forearm"]!.position[0];
    const rightRestX = baseline.bodies["robot_right:forearm"]!.position[0];
    assert.ok(reached.bodies["robot_left:forearm"]!.position[0] > leftRestX + 0.08, `left forearm swings toward the shared work area (${leftRestX.toFixed(3)} -> ${reached.bodies["robot_left:forearm"]!.position[0].toFixed(3)})`);
    assert.ok(reached.bodies["robot_right:forearm"]!.position[0] < rightRestX - 0.08, `right forearm swings toward the shared work area (${rightRestX.toFixed(3)} -> ${reached.bodies["robot_right:forearm"]!.position[0].toFixed(3)})`);
    assert.ok(reached.contacts >= baseline.contacts + 4, `both arms contact the prop / each other (contacts ${baseline.contacts} -> ${reached.contacts})`);
    assert.ok(reached.props.target_block!.position[2] > restBlock[2] + 0.002, "target block is pinched/lifted between both grippers");
    assert.equal(reached.props.workbench!.position[0], 0, "fixed workbench stays in place");
  } finally {
    session.dispose();
  }
});

test("per-robot scene bindings use robotId:jointId keys and isolate one broken robot", () => {
  const project = createRoboticsArmDemoProject();
  const simulator = new MultiBoardSimulator(project.code);
  simulator.attachProject(project);
  simulator.run();
  simulator.advance(0);
  simulator.advance(120);
  const snapshot = simulator.getSnapshot();
  const resolved = resolveSceneJointDrives(TWO_ARM_WORKCELL_SCENE, project, snapshot);
  assert.equal(resolved.activeByRobot.robot_left, 3, "left robot binds all three servos");
  assert.equal(resolved.activeByRobot.robot_right, 3, "right robot binds all three servos independently");
  assert.ok(resolved.drives["robot_left:shoulder"]);
  assert.ok(resolved.drives["robot_right:elbow"]);

  const broken = structuredClone(TWO_ARM_WORKCELL_SCENE) as RoboticsScene;
  for (const joint of broken.robots[1]!.robot.joints) {
    if (joint.actuator) joint.actuator.componentId = "servo_missing";
  }
  const isolated = resolveSceneJointDrives(broken, project, snapshot);
  assert.equal(isolated.activeByRobot.robot_left, 3, "left robot remains active when the right robot's bindings are broken");
  assert.equal(isolated.activeByRobot.robot_right, 0);
  assert.equal(isolated.drives["robot_right:shoulder"]!.enabled, false);
});
