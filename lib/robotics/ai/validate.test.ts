import assert from "node:assert/strict";
import test from "node:test";

import type { CircuitProject } from "../../circuit/types.ts";
import { createRoboticsArmDemoProject } from "../demo-project.ts";
import { ARM_3DOF, ARM_4DOF_GRIPPER, ARM_6DOF, PAN_TILT_2DOF } from "../fixtures.ts";
import type { RoboticsProject } from "../schema.ts";
import {
  probeRobotPhysics,
  validateGeneratedRobot,
  type RobotProbe,
} from "./validate.ts";
import { QUADRUPED_8DOF, QUADRUPED_MICRO_8DOF } from "../fixtures.ts";

function circuitFrom(servos: Array<[id: string, type: string]>): CircuitProject {
  return {
    schemaVersion: 1,
    id: "test-circuit",
    name: "Test circuit",
    description: "",
    board: "arduino-uno",
    components: [
      { id: "uno", type: "arduino-uno", label: "Arduino Uno", x: 0, y: 0 },
      ...servos.map(([id, type], index) => ({
        id,
        type,
        label: `${id} servo`,
        x: 100 + index * 20,
        y: 100,
      })),
    ],
    connections: [],
    code: "",
  } as unknown as CircuitProject;
}

const panTiltCircuit = circuitFrom([["servo_yaw", "sg90-servo"], ["servo_tilt", "sg90-servo"]]);
const arm3Circuit = (() => {
  const project = createRoboticsArmDemoProject();
  delete project.robotics;
  return project;
})();
const arm4Circuit = circuitFrom([
  ["servo_waist", "sg90-servo"],
  ["servo_shoulder", "mg996r-servo"],
  ["servo_elbow", "mg996r-servo"],
  ["servo_wrist", "sg90-servo"],
]);
const arm5Circuit = circuitFrom([
  ["servo_waist", "sg90-servo"],
  ["servo_shoulder", "mg996r-servo"],
  ["servo_elbow", "mg996r-servo"],
  ["servo_wrist", "sg90-servo"],
  ["servo_gripper", "sg90-servo"],
]);
const arm6Circuit = circuitFrom([
  ["servo_waist", "servo"],
  ["servo_shoulder", "servo"],
  ["servo_elbow", "servo"],
  ["servo_wrist_roll", "servo"],
  ["servo_wrist_pitch", "servo"],
  ["servo_tool_roll", "servo"],
]);

function stubProbe(result: { ok: boolean; issues?: string[] } = { ok: true }): RobotProbe {
  return async () => ({ ok: result.ok, issues: result.issues ?? [], steps: result.ok ? 400 : 0 });
}

function removeGripper(robot: RoboticsProject): void {
  for (const link of robot.links) {
    link.parts = link.parts.filter((part) => part.kind !== "gripper");
  }
}

test("real MuJoCo probe and validation accept the pan-tilt, 3-DOF, and 4-DOF gripper fixtures", async () => {
  const panTiltProbe = await probeRobotPhysics(PAN_TILT_2DOF);
  assert.equal(panTiltProbe.ok, true, JSON.stringify(panTiltProbe.issues));
  assert.equal(panTiltProbe.steps, 650);
  assert.deepEqual(panTiltProbe.issues, []);

  for (const [robot, circuitProject, prompt] of [
    [PAN_TILT_2DOF, panTiltCircuit, "Build a 2-DOF pan-tilt mount with two servos"],
    [ARM_3DOF, arm3Circuit, "Create a 3-DOF robot arm"],
    [ARM_4DOF_GRIPPER, arm4Circuit, "Create a 4-DOF robot arm with a gripper"],
    [ARM_6DOF, arm6Circuit, "make a 6dof robot arm"],
  ] as const) {
    const result = await validateGeneratedRobot(robot, { circuitProject, prompt });
    assert.equal(result.ok, true, `${robot.name}: ${JSON.stringify(result.ok ? [] : result.issues)}`);
    if (result.ok) {
      assert.deepEqual(result.robot, robot);
      assert.deepEqual(result.warnings, []);
      assert.deepEqual(result.issues, []);
    }
  }
});

const quadrupedMicroCircuit = circuitFrom([
  ["servo_hip_front_left", "sg90-servo"],
  ["servo_knee_front_left", "sg90-servo"],
  ["servo_hip_front_right", "sg90-servo"],
  ["servo_knee_front_right", "sg90-servo"],
  ["servo_hip_rear_left", "sg90-servo"],
  ["servo_knee_rear_left", "sg90-servo"],
  ["servo_hip_rear_right", "sg90-servo"],
  ["servo_knee_rear_right", "sg90-servo"],
]);

test("powered home hold rejects an under-torqued SG90 quadruped and accepts the micro quadruped", async () => {
  const heavy = structuredClone(QUADRUPED_8DOF);
  for (const joint of heavy.joints) {
    if (joint.actuator) joint.actuator.servoModel = "sg90";
  }
  const heavyProbe = await probeRobotPhysics(heavy);
  assert.equal(heavyProbe.ok, false, "the large 2.4 kg body collapses SG90 servos");
  assert.ok(heavyProbe.issues.some((issue) => /did not hold its home pose.*too heavy for its servos/i.test(issue)), JSON.stringify(heavyProbe.issues));
  const heavyValidation = await validateGeneratedRobot(heavy, {
    circuitProject: quadrupedMicroCircuit,
    prompt: "Make a headless quadruped robot with 8 SG90 servos.",
  });
  assert.equal(heavyValidation.ok, false);
  assert.ok(heavyValidation.issues.some((issue) => /too heavy for its servos/i.test(issue)), JSON.stringify(heavyValidation.issues));

  const micro = structuredClone(QUADRUPED_MICRO_8DOF);
  const microValidation = await validateGeneratedRobot(micro, {
    circuitProject: quadrupedMicroCircuit,
    prompt: "Make a headless quadruped robot with 8 SG90 servos and make it walk forward.",
  });
  assert.equal(microValidation.ok, true, microValidation.ok ? "" : JSON.stringify(microValidation.issues));
  if (microValidation.ok) assert.equal(microValidation.robot.name, "Micro Quadruped 8-DOF (SG90)");
});

test("pan-tilt heads without pivot hardware receive a hub disc that bridges both bracket ears", async () => {
  const floating = structuredClone(PAN_TILT_2DOF);
  const head = floating.links.find((link) => link.id === "head")!;
  head.parts = head.parts.filter((part) => !(part.kind === "disc" && Math.abs((part.rotationDeg ?? [0, 0, 0])[1]) > 45));
  const result = await validateGeneratedRobot(floating, {
    circuitProject: panTiltCircuit,
    prompt: "Build a 2-DOF pan-tilt mount with two servos",
    skipPhysicsProbe: true,
  });
  assert.equal(result.ok, true, JSON.stringify(result.ok ? [] : result.issues));
  if (!result.ok) return;
  const headParts = result.robot.links.find((link) => link.id === "head")!.parts;
  const caps = headParts.filter((part) =>
    part.kind === "disc"
    && JSON.stringify(part.rotationDeg) === JSON.stringify([0, 90, 0])
    && (part.origin?.[0] ?? 0) * (part.origin?.[0] ?? 0) > 0.0009
  );
  assert.equal(caps.length, 2, "head has bearing caps on both outer ear faces");
  assert.ok(caps.some((part) => (part.origin?.[0] ?? 0) < -0.03) && caps.some((part) => (part.origin?.[0] ?? 0) > 0.03));
  const axle = headParts.find((part) => part.kind === "rod" && JSON.stringify(part.rotationDeg) === JSON.stringify([0, 90, 0]));
  assert.ok(axle && axle.kind === "rod" && axle.length >= 0.064 * 1.04 - 0.01, "head has a steel axle rod spanning the bracket width");
  assert.ok(result.warnings.some((warning) => /pivot axle and bearing caps.*head/.test(warning)), JSON.stringify(result.warnings));
});

test("actuated gripper binds a spare fifth servo while static grippers keep the four-servo contract", async () => {
  const robot = structuredClone(ARM_4DOF_GRIPPER);
  const wrist = robot.links.find((link) => link.id === "wrist")!;
  const gripper = wrist.parts.find((part) => part.kind === "gripper")!;
  assert.equal(gripper.kind, "gripper");
  if (gripper.kind !== "gripper") return;
  gripper.actuator = { componentId: "servo_gripper", servoModel: "sg90", closedAngleDeg: 0, openAngleDeg: 180 };

  const actuated = await validateGeneratedRobot(robot, {
    circuitProject: arm5Circuit,
    prompt: "Create a 4-DOF robot arm with 5 servos and a gripper that opens and closes",
    skipPhysicsProbe: true,
  });
  assert.equal(actuated.ok, true, JSON.stringify(actuated.ok ? [] : actuated.issues));
  if (actuated.ok) {
    const savedGripper = actuated.robot.links.find((link) => link.id === "wrist")!.parts.find((part) => part.kind === "gripper");
    assert.equal(savedGripper?.kind === "gripper" ? savedGripper.actuator?.componentId : undefined, "servo_gripper");
  }

  const duplicate = structuredClone(robot);
  const duplicateGripper = duplicate.links.find((link) => link.id === "wrist")!.parts.find((part) => part.kind === "gripper")!;
  if (duplicateGripper.kind === "gripper" && duplicateGripper.actuator) {
    duplicateGripper.actuator.componentId = "servo_wrist";
  }
  const duplicateResult = await validateGeneratedRobot(duplicate, {
    circuitProject: arm5Circuit,
    prompt: "Create a 4-DOF robot arm with 5 servos and a gripper",
    skipPhysicsProbe: true,
  });
  assert.equal(duplicateResult.ok, false);
  if (!duplicateResult.ok) {
    assert.ok(duplicateResult.issues.some((issue) => /already bound (?:to joint "wrist"|by wrist)/.test(issue)), JSON.stringify(duplicateResult.issues));
  }

  const noSpare = await validateGeneratedRobot(robot, {
    circuitProject: arm4Circuit,
    prompt: "Create a 4-DOF robot arm with a gripper that opens and closes",
    skipPhysicsProbe: true,
  });
  assert.equal(noSpare.ok, false);
  if (!noSpare.ok) {
    assert.ok(noSpare.issues.some((issue) => /must have exactly 4 driven actuators/.test(issue)), JSON.stringify(noSpare.issues));
  }
});

test("schema-invalid robots are rejected with path-specific issues", async () => {
  const empty = await validateGeneratedRobot({ schemaVersion: 1, name: "Broken", links: [], joints: [] }, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    skipPhysicsProbe: true,
  });
  assert.equal(empty.ok, false);
  if (!empty.ok) {
    assert.ok(empty.issues.some((issue) => issue.startsWith("$.links")));
  }

  const badJoints = await validateGeneratedRobot({
    schemaVersion: 1,
    name: "Broken joints",
    links: [structuredClone(PAN_TILT_2DOF.links[0])],
    joints: "not-an-array",
  }, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    skipPhysicsProbe: true,
  });
  assert.equal(badJoints.ok, false);
  if (!badJoints.ok) {
    assert.ok(badJoints.issues.some((issue) => issue.startsWith("$.joints")));
  }
});

test("binding validation requires every joint to bind one distinct supplied servo with matching model and centered offset", async () => {
  const validate = (robot: unknown) => validateGeneratedRobot(robot, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    skipPhysicsProbe: true,
  });

  const wrongId = structuredClone(ARM_3DOF);
  wrongId.joints[0]!.actuator!.componentId = "servo_invented";
  const wrongIdResult = await validate(wrongId);
  assert.equal(wrongIdResult.ok, false);
  if (!wrongIdResult.ok) {
    assert.ok(wrongIdResult.issues.some((issue) => /not a supplied circuit servo component/.test(issue)));
    assert.ok(wrongIdResult.issues.some((issue) => /Servo component "servo_waist".*not bound/.test(issue)));
  }

  const duplicate = structuredClone(ARM_3DOF);
  duplicate.joints[1]!.actuator!.componentId = "servo_waist";
  duplicate.joints[1]!.actuator!.servoModel = "sg90";
  const duplicateResult = await validate(duplicate);
  assert.equal(duplicateResult.ok, false);
  if (!duplicateResult.ok) {
    assert.ok(duplicateResult.issues.some((issue) => /already bound (?:to|by) joint "waist"/.test(issue)));
  }

  const missingActuator = structuredClone(ARM_3DOF);
  delete missingActuator.joints[2]!.actuator;
  const missingResult = await validate(missingActuator);
  assert.equal(missingResult.ok, false);
  if (!missingResult.ok) {
    assert.ok(missingResult.issues.some((issue) => /actuator is required/.test(issue)));
  }

  const wrongModel = structuredClone(ARM_3DOF);
  wrongModel.joints[1]!.actuator!.servoModel = "sg90";
  const wrongModelResult = await validate(wrongModel);
  assert.equal(wrongModelResult.ok, false);
  if (!wrongModelResult.ok) {
    assert.ok(wrongModelResult.issues.some((issue) => /servoModel must be "mg996r"/.test(issue)));
  }

  const wrongOffset = structuredClone(ARM_3DOF);
  wrongOffset.joints[2]!.actuator!.offsetDeg = 15;
  const wrongOffsetResult = await validate(wrongOffset);
  assert.equal(wrongOffsetResult.ok, false);
  if (!wrongOffsetResult.ok) {
    assert.ok(wrongOffsetResult.issues.some((issue) => /offsetDeg is 15 but must be 0 \(= homeDeg - direction \* 90\)/.test(issue)));
  }

  const missingServo = structuredClone(ARM_3DOF);
  const extraServoCircuit = circuitFrom([
    ["servo_waist", "sg90-servo"],
    ["servo_shoulder", "mg996r-servo"],
    ["servo_elbow", "mg996r-servo"],
    ["servo_spare", "sg90-servo"],
  ]);
  const missingServoResult = await validateGeneratedRobot(missingServo, {
    circuitProject: extraServoCircuit,
    prompt: "Create a 3-DOF robot arm",
    skipPhysicsProbe: true,
  });
  assert.equal(missingServoResult.ok, false);
  if (!missingServoResult.ok) {
    assert.ok(missingServoResult.issues.some((issue) => /must have exactly 4 joints, one for each supplied servo component, but it has 3/.test(issue)));
    assert.ok(missingServoResult.issues.some((issue) => /"servo_spare".*not bound/.test(issue)));
  }
});

test("electronic parts and top-level wiring/electronics fields are rejected from 3D robots", async () => {
  const withServoPart = structuredClone(ARM_3DOF) as RoboticsProject & { servos?: unknown };
  withServoPart.links[1]!.parts.push({ kind: "servo", origin: [0, 0, 0] } as never);
  withServoPart.servos = [{ componentId: "servo_waist" }];
  const result = await validateGeneratedRobot(withServoPart, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    skipPhysicsProbe: true,
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some((issue) => /"servo" is electronic: 3D robot parts must be mechanical only/.test(issue)));
    assert.ok(result.issues.some((issue) => /\$\.servos is not allowed/.test(issue)));
    assert.ok(result.issues.some((issue) => /Unknown field "servos"/.test(issue)));
    assert.ok(result.issues.some((issue) => /Expected one of: plate, disc, link, bracket, gripper, fastener/.test(issue)));
  }

  for (const kind of ["pcb", "led", "wire", "motor", "camera", "sensor"]) {
    const robot = structuredClone(ARM_3DOF) as RoboticsProject;
    (robot.links[0]!.parts as unknown as Array<Record<string, unknown>>).push({ kind, origin: [0, 0, 0] });
    const rejected = await validateGeneratedRobot(robot, {
      circuitProject: arm3Circuit,
      prompt: "Create a 3-DOF robot arm",
      skipPhysicsProbe: true,
    });
    assert.equal(rejected.ok, false, kind);
    if (!rejected.ok) {
      assert.ok(rejected.issues.some((issue) => new RegExp(`"${kind}" is electronic`).test(issue)), kind);
    }
  }
});

test("gripper rule requires one end-link gripper for arm-like robots unless explicitly excluded", async () => {
  const noGripper = structuredClone(ARM_3DOF);
  removeGripper(noGripper);

  const requiredResult = await validateGeneratedRobot(noGripper, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    skipPhysicsProbe: true,
  });
  assert.equal(requiredResult.ok, false);
  if (!requiredResult.ok) {
    assert.ok(requiredResult.issues.some((issue) => /must include exactly one gripper part/.test(issue)));
  }

  const excludedResult = await validateGeneratedRobot(noGripper, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm with no gripper",
    skipPhysicsProbe: true,
  });
  assert.equal(excludedResult.ok, true, JSON.stringify(excludedResult.ok ? [] : excludedResult.issues));

  const forbiddenResult = await validateGeneratedRobot(ARM_3DOF, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm with no gripper",
    skipPhysicsProbe: true,
  });
  assert.equal(forbiddenResult.ok, false);
  if (!forbiddenResult.ok) {
    assert.ok(forbiddenResult.issues.some((issue) => /explicitly excludes a gripper/.test(issue)));
  }

  const twoGrippers = structuredClone(ARM_3DOF) as unknown as { links: Array<{ parts: Array<Record<string, unknown>> }> };
  const forearm = twoGrippers.links.find((link) => link.parts.some((part) => part.kind === "gripper"))!;
  forearm.parts.push({ ...structuredClone(forearm.parts.find((part) => part.kind === "gripper")!) });
  const twoResult = await validateGeneratedRobot(twoGrippers, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    skipPhysicsProbe: true,
  });
  assert.equal(twoResult.ok, false);
  if (!twoResult.ok) {
    assert.ok(twoResult.issues.some((issue) => /at most one gripper part/.test(issue)));
  }

  const nonLeafGripper = structuredClone(ARM_3DOF);
  const gripperPart = nonLeafGripper.links.flatMap((link) => link.parts).find((part) => part.kind === "gripper")!;
  removeGripper(nonLeafGripper);
  nonLeafGripper.links.find((link) => link.id === "turret")!.parts.push(structuredClone(gripperPart));
  const nonLeafResult = await validateGeneratedRobot(nonLeafGripper, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    skipPhysicsProbe: true,
  });
  assert.equal(nonLeafResult.ok, false);
  if (!nonLeafResult.ok) {
    assert.ok(nonLeafResult.issues.some((issue) => /not an end link/.test(issue)));
  }

  const panTiltWithGripper = structuredClone(PAN_TILT_2DOF);
  panTiltWithGripper.links.find((link) => link.id === "head")!.parts.push({ ...structuredClone(gripperPart), origin: [0, 0, 0] });
  const panTiltResult = await validateGeneratedRobot(panTiltWithGripper, {
    circuitProject: panTiltCircuit,
    prompt: "Build a 2-DOF pan-tilt mount",
    skipPhysicsProbe: true,
  });
  assert.equal(panTiltResult.ok, true, JSON.stringify(panTiltResult.ok ? [] : panTiltResult.issues));
});

test("joint origins must sit on parent geometry and child geometry must touch its frame origin", async () => {
  const validate = (robot: unknown) => validateGeneratedRobot(robot, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    skipPhysicsProbe: true,
  });

  const farOrigin = structuredClone(ARM_3DOF);
  farOrigin.joints[0]!.origin = [0, 0, 0.5];
  const originResult = await validate(farOrigin);
  assert.equal(originResult.ok, false);
  if (!originResult.ok) {
    assert.ok(originResult.issues.some((issue) => /origin \[0, 0, 0\.5\] is .* m from the geometry of parent link "base"/.test(issue)));
  }

  const floatingChild = structuredClone(ARM_3DOF);
  const turret = floatingChild.links.find((link) => link.id === "turret")!;
  for (const part of turret.parts) {
    const origin = part.origin ?? [0, 0, 0];
    part.origin = [origin[0], origin[1], origin[2] + 0.2];
  }
  const childResult = await validate(floatingChild);
  assert.equal(childResult.ok, false);
  if (!childResult.ok) {
    assert.ok(childResult.issues.some((issue) => /child link "turret" geometry is .* m from its local frame origin/.test(issue)));
  }
});

test("small floating joint gaps are auto-snapped to parent geometry with a warning", async () => {
  const floating = structuredClone(ARM_3DOF);
  const elbow = floating.joints.find((joint) => joint.id === "elbow")!;
  elbow.origin = [0, 0, 0.16]; // upper arm top is z=0.145: a 1.5 cm visible gap
  const untouched = structuredClone(floating);

  const result = await validateGeneratedRobot(floating, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    skipPhysicsProbe: true,
  });
  assert.equal(result.ok, true, JSON.stringify(result.ok ? [] : result.issues));
  if (result.ok) {
    const snappedOrigin = result.robot.joints.find((joint) => joint.id === "elbow")!.origin;
    assert.ok(Math.abs(snappedOrigin[2] - 0.145) < 1e-9, `expected elbow z near 0.145, got ${snappedOrigin[2]}`);
    assert.ok(result.warnings.some((warning) => /Snapped joint "elbow" origin from \[0, 0, 0\.16\] to \[0, 0, 0\.145\]/.test(warning)));
    assert.deepEqual(floating, untouched, "validation must not mutate the caller's raw robot");
  }

  const floatingChild = structuredClone(ARM_3DOF);
  const forearm = floatingChild.links.find((link) => link.id === "forearm")!;
  for (const part of forearm.parts) {
    const origin = part.origin ?? [0, 0, 0];
    part.origin = [origin[0], origin[1], origin[2] + 0.01];
  }
  const childResult = await validateGeneratedRobot(floatingChild, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    skipPhysicsProbe: true,
  });
  assert.equal(childResult.ok, true, JSON.stringify(childResult.ok ? [] : childResult.issues));
  if (childResult.ok) {
    assert.ok(childResult.warnings.some((warning) => /Shifted child link "forearm" geometry/.test(warning)));
    const fixedForearm = childResult.robot.links.find((link) => link.id === "forearm")!;
    const gripper = fixedForearm.parts.find((part) => part.kind === "gripper")!;
    assert.ok(Math.abs((gripper.origin?.[2] ?? 0) - 0.125) < 1e-9, "child geometry should shift back to the joint frame");
  }
});

test("misoriented clevis brackets are rotated to flank the pitch axis and disconnected link parts are rejected", async () => {
  const aligned = await validateGeneratedRobot(ARM_3DOF, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    skipPhysicsProbe: true,
  });
  assert.equal(aligned.ok, true, JSON.stringify(aligned.ok ? [] : aligned.issues));
  if (aligned.ok) {
    assert.equal(aligned.warnings.some((warning) => /Rotated clevis bracket/.test(warning)), false);
  }

  const misoriented = structuredClone(ARM_3DOF);
  const bracket = misoriented.links.find((link) => link.id === "turret")!.parts.find((part) => part.kind === "bracket")!;
  bracket.rotationDeg = [0, 0, 0];
  const untouchedMisoriented = structuredClone(misoriented);
  const misorientedResult = await validateGeneratedRobot(misoriented, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    skipPhysicsProbe: true,
  });
  assert.equal(misorientedResult.ok, true, JSON.stringify(misorientedResult.ok ? [] : misorientedResult.issues));
  if (misorientedResult.ok) {
    const fixedBracket = misorientedResult.robot.links.find((link) => link.id === "turret")!.parts.find((part) => part.kind === "bracket")!;
    assert.deepEqual(fixedBracket.rotationDeg, [0, 0, 90]);
    assert.ok(misorientedResult.warnings.some((warning) => /Rotated clevis bracket on link "turret"/.test(warning)));
    assert.deepEqual(misoriented, untouchedMisoriented, "validation must not mutate the caller's raw robot");
  }

  const disconnected = structuredClone(ARM_3DOF);
  const floatingBracket = disconnected.links.find((link) => link.id === "turret")!.parts.find((part) => part.kind === "bracket")!;
  floatingBracket.origin = [(floatingBracket.origin?.[0] ?? 0), (floatingBracket.origin?.[1] ?? 0), (floatingBracket.origin?.[2] ?? 0) + 0.012];
  const disconnectedResult = await validateGeneratedRobot(disconnected, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    skipPhysicsProbe: true,
  });
  assert.equal(disconnectedResult.ok, false);
  if (!disconnectedResult.ok) {
    assert.ok(disconnectedResult.issues.some((issue) => /disconnected part\(s\)/.test(issue) && /do not touch the rest of the link/.test(issue)));
  }
});

test("small root ground offsets are auto-grounded while large offsets still fail", async () => {
  const sunk = structuredClone(ARM_3DOF);
  const delta = -0.01;
  for (const part of sunk.links[0]!.parts) {
    const origin = part.origin ?? [0, 0, 0];
    part.origin = [origin[0], origin[1], origin[2] + delta];
  }
  for (const joint of sunk.joints.filter((item) => item.parentLinkId === "base")) {
    joint.origin = [joint.origin[0], joint.origin[1], joint.origin[2] + delta];
  }
  const untouched = structuredClone(sunk);

  const result = await validateGeneratedRobot(sunk, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    skipPhysicsProbe: true,
  });
  assert.equal(result.ok, true, JSON.stringify(result.ok ? [] : result.issues));
  if (result.ok) {
    const fixedBase = result.robot.links.find((link) => link.id === "base")!;
    const originalBaseZ = ARM_3DOF.links.find((link) => link.id === "base")!.parts[0]!.origin?.[2] ?? 0;
    assert.ok(Math.abs((fixedBase.parts[0]!.origin?.[2] ?? 0) - originalBaseZ) < 1e-9);
    const fixedWaist = result.robot.joints.find((joint) => joint.id === "waist")!;
    assert.ok(Math.abs(fixedWaist.origin[2] - ARM_3DOF.joints.find((joint) => joint.id === "waist")!.origin[2]) < 1e-9);
    assert.ok(result.warnings.some((warning) => /Shifted robot root "base"/.test(warning)));
    assert.deepEqual(sunk, untouched, "validation must not mutate the caller's raw robot");
  }

  const tooDeep = structuredClone(sunk);
  for (const part of tooDeep.links[0]!.parts) {
    const origin = part.origin ?? [0, 0, 0];
    part.origin = [origin[0], origin[1], origin[2] - 0.1];
  }
  const failed = await validateGeneratedRobot(tooDeep, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    skipPhysicsProbe: true,
  });
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.ok(failed.issues.some((issue) => /must rest on the ground plane/.test(issue)));
});

test("grounded root and connected-tree requirements reject floating, disconnected, and cyclic robots", async () => {
  const validate = (robot: unknown) => validateGeneratedRobot(robot, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    skipPhysicsProbe: true,
  });

  const floating = structuredClone(ARM_3DOF);
  for (const part of floating.links[0]!.parts) {
    const origin = part.origin ?? [0, 0, 0];
    part.origin = [origin[0], origin[1], origin[2] + 0.2];
  }
  const floatingResult = await validate(floating);
  assert.equal(floatingResult.ok, false);
  if (!floatingResult.ok) {
    assert.ok(floatingResult.issues.some((issue) => /Root link "base" must rest on the ground plane/.test(issue)));
  }

  const disconnected = structuredClone(ARM_3DOF);
  disconnected.joints = disconnected.joints.filter((joint) => joint.id !== "elbow");
  const disconnectedResult = await validate(disconnected);
  assert.equal(disconnectedResult.ok, false);
  if (!disconnectedResult.ok) {
    assert.ok(disconnectedResult.issues.some((issue) => /exactly one root link|All links must be connected/i.test(issue)));
  }

  const cyclic = structuredClone(ARM_3DOF);
  const loopJoint = structuredClone(cyclic.joints[2]!);
  loopJoint.id = "wrist";
  loopJoint.name = "Wrist";
  loopJoint.parentLinkId = "forearm";
  loopJoint.childLinkId = "base";
  delete loopJoint.actuator;
  cyclic.joints.push(loopJoint);
  const cyclicResult = await validate(cyclic);
  assert.equal(cyclicResult.ok, false);
  if (!cyclicResult.ok) {
    assert.ok(cyclicResult.issues.some((issue) => /cycle detected/i.test(issue)), JSON.stringify(cyclicResult.issues));
  }
});

test("headless MuJoCo probe failures and thrown probe errors block publication with actionable issues", async () => {
  const failingProbe: RobotProbe = async () => ({
    ok: false,
    issues: ["Headless MuJoCo probe produced non-finite state during powered hold."],
    steps: 50,
  });
  const failed = await validateGeneratedRobot(ARM_3DOF, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    probe: failingProbe,
  });
  assert.equal(failed.ok, false);
  if (!failed.ok) {
    assert.deepEqual(failed.issues, ["Headless MuJoCo probe produced non-finite state during powered hold."]);
  }

  const thrown = await validateGeneratedRobot(ARM_3DOF, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    probe: async () => { throw new Error("wasm exploded"); },
  });
  assert.equal(thrown.ok, false);
  if (!thrown.ok) {
    assert.ok(thrown.issues.some((issue) => /Headless MuJoCo probe threw: wasm exploded/.test(issue)));
  }

  let probeCalls = 0;
  const accepted = await validateGeneratedRobot(ARM_3DOF, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    probe: async (robot) => {
      probeCalls += 1;
      assert.equal(robot.name, ARM_3DOF.name);
      return { ok: true, issues: [], steps: 400 };
    },
  });
  assert.equal(accepted.ok, true);
  assert.equal(probeCalls, 1);

  const invalidBeforeProbe = structuredClone(ARM_3DOF);
  invalidBeforeProbe.joints[0]!.origin = [0, 0, 0.5];
  let probeCalledOnInvalid = false;
  await validateGeneratedRobot(invalidBeforeProbe, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    probe: async () => {
      probeCalledOnInvalid = true;
      return { ok: true, issues: [], steps: 1 };
    },
  });
  assert.equal(probeCalledOnInvalid, false, "deterministic validation must run before MuJoCo");
});

test("validation is deterministic and returns an isolated robot clone", async () => {
  const first = await validateGeneratedRobot(ARM_3DOF, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    probe: stubProbe(),
  });
  const second = await validateGeneratedRobot(ARM_3DOF, {
    circuitProject: arm3Circuit,
    prompt: "Create a 3-DOF robot arm",
    probe: stubProbe(),
  });
  assert.deepEqual(first, second);
  assert.equal(first.ok, true);
  if (first.ok) {
    assert.notEqual(first.robot, ARM_3DOF);
    assert.deepEqual(first.robot, ARM_3DOF);
  }
});
