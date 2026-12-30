import assert from "node:assert/strict";
import test from "node:test";

import {
  ARM_3DOF,
  ARM_4DOF_GRIPPER,
  cloneRobotFixture,
  LEGACY_GEOMETRY_ROBOT,
  PAN_TILT_2DOF,
  VALID_ROBOT_FIXTURES,
} from "./fixtures.ts";
import { ROBOTICS_LIMITS, safeParseRoboticsProject, type RoboticsProject } from "./schema.ts";

type MutableRecord = Record<string, unknown>;
type MutableLink = MutableRecord & { geometry?: MutableRecord[]; parts?: MutableRecord[] };
type MutableRobot = MutableRecord & {
  links: MutableLink[];
  joints: Array<MutableRecord & { limits: MutableRecord; actuator?: MutableRecord; servoHardware?: MutableRecord }>;
};

function expectInvalidWith(
  base: RoboticsProject,
  mutate: (robot: MutableRobot) => void,
  fragment: string,
) {
  const robot = cloneRobotFixture(base) as unknown as MutableRobot;
  mutate(robot);
  const result = safeParseRoboticsProject(robot);
  assert.equal(result.success, false, "expected robotics model to be rejected");
  if (!result.success) {
    const details = result.issues.map((issue) => `${issue.path}: ${issue.message}`);
    assert.ok(
      details.some((detail) => detail.includes(fragment)),
      `expected an issue mentioning "${fragment}", got ${JSON.stringify(details)}`,
    );
  }
}

function expectInvalid(mutate: (robot: MutableRobot) => void, fragment: string) {
  expectInvalidWith(PAN_TILT_2DOF, mutate, fragment);
}

function expectInvalidLegacy(mutate: (robot: MutableRobot) => void, fragment: string) {
  expectInvalidWith(LEGACY_GEOMETRY_ROBOT, mutate, fragment);
}

test("valid reference arm fixtures pass structural validation", () => {
  assert.equal(VALID_ROBOT_FIXTURES.length, 3);
  for (const fixture of VALID_ROBOT_FIXTURES) {
    const result = safeParseRoboticsProject(fixture);
    assert.equal(result.success, true, `${fixture.name} should be valid: ${result.success ? "" : JSON.stringify(result.issues)}`);
    for (const link of fixture.links) {
      assert.ok(link.parts && link.parts.length >= 1, `${fixture.name}.${link.id} should use parts`);
    }
  }
  assert.equal(ARM_3DOF.links.length, 4);
  assert.equal(ARM_4DOF_GRIPPER.joints.length, 4);
  assert.equal(safeParseRoboticsProject(LEGACY_GEOMETRY_ROBOT).success, true, "legacy geometry model stays valid");
});

test("fixtures round-trip through JSON unchanged", () => {
  for (const fixture of [...VALID_ROBOT_FIXTURES, LEGACY_GEOMETRY_ROBOT]) {
    const parsed = safeParseRoboticsProject(JSON.parse(JSON.stringify(fixture)));
    assert.equal(parsed.success, true);
    if (parsed.success) assert.deepEqual(parsed.data, fixture);
  }
});

test("rejects non-objects and version mismatches", () => {
  assert.equal(safeParseRoboticsProject(null).success, false);
  assert.equal(safeParseRoboticsProject([]).success, false);
  assert.equal(safeParseRoboticsProject("robot").success, false);
  expectInvalid((robot) => { robot.schemaVersion = 2; }, "$.schemaVersion");
  expectInvalid((robot) => { delete robot.schemaVersion; }, "$.schemaVersion");
});

test("rejects blank/oversized names and unknown fields", () => {
  expectInvalid((robot) => { robot.name = "   "; }, "$.name");
  expectInvalid((robot) => { robot.name = "x".repeat(ROBOTICS_LIMITS.maxNameLength + 1); }, "$.name");
  expectInvalid((robot) => { robot.extra = true; }, "$.extra");
  expectInvalid((robot) => { robot.links[0].extra = 1; }, "$.links[0].extra");
  expectInvalid((robot) => { robot.links[0].parts![0].extra = 1; }, "$.links[0].parts[0].extra");
  expectInvalid((robot) => { robot.joints[0].extra = 1; }, "$.joints[0].extra");
});

test("rejects invalid link ids, duplicates, and link count", () => {
  expectInvalid((robot) => { robot.links[0].id = "Bad Id"; }, "$.links[0].id");
  expectInvalid((robot) => { robot.links[1].id = robot.links[0].id; }, "$.links[1].id");
  expectInvalid((robot) => {
    robot.links = Array.from({ length: ROBOTICS_LIMITS.maxLinks + 1 }, (_, index) => ({
      id: `l${index}`, name: `L${index}`, parts: [{ kind: "plate", size: [0.1, 0.1, 0.01] }],
    }));
    robot.joints = [];
  }, "$.links");
});

test("rejects legacy geometry bounds (fallback compatibility path)", () => {
  expectInvalidLegacy((robot) => { robot.links[0].geometry = []; }, "$.links[0].geometry");
  expectInvalidLegacy((robot) => { robot.links[0].geometry![0].kind = "cone"; }, "$.links[0].geometry[0].kind");
  expectInvalidLegacy((robot) => { robot.links[0].geometry![0].size = [0, 0.1, 0.1]; }, "$.links[0].geometry[0].size");
  expectInvalidLegacy((robot) => { robot.links[0].geometry![0].size = [1, 1]; }, "$.links[0].geometry[0].size");
  expectInvalidLegacy((robot) => { robot.links[0].geometry![0].size = [9, 0.1, 0.1]; }, "$.links[0].geometry[0].size");
  expectInvalidLegacy((robot) => { robot.links[0].geometry![0].color = "#ABCDEF"; }, "$.links[0].geometry[0].color");
  expectInvalidLegacy((robot) => {
    robot.links[0].geometry = Array.from({ length: ROBOTICS_LIMITS.maxGeometryPerLink + 1 }, () => ({ kind: "sphere", radius: 0.01 }));
  }, "$.links[0].geometry");
});

test("rejects too many total geometry primitives", () => {
  const robot: RoboticsProject = {
    schemaVersion: 1,
    name: "Too much geometry",
    links: Array.from({ length: 7 }, (_, index) => ({
      id: `link${index}`,
      name: `Link ${index}`,
      geometry: Array.from({ length: 8 }, () => ({ kind: "sphere" as const, radius: 0.01 })),
    })),
    joints: [],
  };
  const result = safeParseRoboticsProject(robot);
  assert.equal(result.success, false);
  if (!result.success) {
    assert.ok(result.issues.some((issue) => /Total geometry primitives/.test(issue.message)));
  }
});

test("validates hardware parts: missing kinds, bounds, enums, and counts", () => {
  expectInvalid((robot) => { robot.links[0].parts = []; }, "$.links[0].parts");
  expectInvalid((robot) => { robot.links[0].parts![0].kind = "servo"; }, "$.links[0].parts[0].kind");
  expectInvalid((robot) => { delete robot.links[0].parts![0].kind; }, "$.links[0].parts[0].kind");
  expectInvalid((robot) => { robot.links[0].parts![0].size = [0.1, 0.1]; }, "$.links[0].parts[0].size");
  expectInvalid((robot) => { robot.links[0].parts![0].size = [0.1, 0, 0.01]; }, "$.links[0].parts[0].size");
  expectInvalid((robot) => { robot.links[0].parts![0].size = [1, 1, 0.01]; }, "$.links[0].parts[0].size");
  expectInvalid((robot) => { robot.links[0].parts![0].material = "gold"; }, "$.links[0].parts[0].material");
  expectInvalid((robot) => { robot.links[0].parts![0].holes = "diagonal"; }, "$.links[0].parts[0].holes");
  expectInvalid((robot) => { robot.links[0].parts![0].cornerRadius = 0.5; }, "$.links[0].parts[0].cornerRadius");
  expectInvalid((robot) => { robot.links[0].parts![0].origin = [0, 0]; }, "$.links[0].parts[0].origin");
  expectInvalid((robot) => { robot.links[0].parts![0].rotationDeg = [0, 0, 1000]; }, "$.links[0].parts[0].rotationDeg[2]");
  expectInvalid((robot) => {
    robot.links[0].parts = Array.from({ length: ROBOTICS_LIMITS.maxPartsPerLink + 1 }, () => ({ kind: "plate", size: [0.05, 0.05, 0.005] }));
  }, "$.links[0].parts");
  expectInvalid((robot) => {
    robot.links = Array.from({ length: 7 }, (_, index) => ({
      id: `link${index}`,
      name: `Link ${index}`,
      parts: Array.from({ length: 11 }, () => ({ kind: "plate", size: [0.05, 0.05, 0.005] })),
    }));
    robot.joints = [];
  }, "Total hardware parts");
  expectInvalid((robot) => { delete robot.links[0].parts; }, "$.links[0].parts");
});

test("validates disc and strut parts; legacy camera parts and materials remain accepted for saved projects", () => {
  const robot = cloneRobotFixture(PAN_TILT_2DOF);
  robot.links[0].parts = [
    { kind: "disc", radius: 0.046, thickness: 0.006, teeth: true, holes: "boltCircle" },
    { kind: "strut", length: 0.07, width: 0.038, holes: true },
  ];
  assert.equal(safeParseRoboticsProject(robot).success, true);
  expectInvalid((r) => { r.links[0].parts![0] = { kind: "disc", radius: 0.001 }; }, "$.links[0].parts[0].radius");
  expectInvalid((r) => { r.links[0].parts![0] = { kind: "disc", radius: 0.04, teeth: "yes" }; }, "$.links[0].parts[0].teeth");
  expectInvalid((r) => { r.links[0].parts![0] = { kind: "disc", radius: 0.04, holes: "diagonal" }; }, "$.links[0].parts[0].holes");
  expectInvalid((r) => { r.links[0].parts![0] = { kind: "disc", radius: 0.04, extra: 1 }; }, "$.links[0].parts[0].extra");
  expectInvalid((r) => { r.links[0].parts![0] = { kind: "strut", length: 0.001 }; }, "$.links[0].parts[0].length");
  expectInvalid((r) => { r.links[0].parts![0] = { kind: "strut", length: 0.07, holes: "yes" }; }, "$.links[0].parts[0].holes");
  expectInvalid((r) => { r.links[0].parts![0] = { kind: "strut", length: 0.07, width: 0.5 }; }, "$.links[0].parts[0].width");

  // Legacy v1 saved parts stay loadable: camera kind and electronics material ids.
  const legacyParts = cloneRobotFixture(PAN_TILT_2DOF);
  legacyParts.links[2].parts = [{ kind: "camera", boardWidth: 0.032, boardHeight: 0.03, lensRadius: 0.011 }];
  assert.equal(safeParseRoboticsProject(legacyParts).success, true);
  const legacyMaterial = cloneRobotFixture(PAN_TILT_2DOF);
  legacyMaterial.links[2].parts = [{ kind: "plate", size: [0.05, 0.05, 0.01], material: "servo-blue" }];
  assert.equal(safeParseRoboticsProject(legacyMaterial).success, true);
});

test("validates each part kind's required fields", () => {
  // link
  expectInvalid((robot) => { robot.links[2].parts![0] = { kind: "link", style: "tube", length: 0.1, width: 0.03, thickness: 0.008 }; }, "$.links[2].parts[0].style");
  expectInvalid((robot) => { robot.links[2].parts![0] = { kind: "link", style: "beam", length: 0.001, width: 0.03, thickness: 0.008 }; }, "$.links[2].parts[0].length");
  expectInvalid((robot) => { robot.links[2].parts![0] = { kind: "link", style: "beam", length: 0.1, width: 0.03, thickness: 0.008, lighteningHoles: "yes" }; }, "$.links[2].parts[0].lighteningHoles");
  // bracket
  expectInvalid((robot) => { robot.links[1].parts![1] = { kind: "bracket", style: "z", width: 0.06, height: 0.05, depth: 0.04, thickness: 0.003 }; }, "$.links[1].parts[1].style");
  expectInvalid((robot) => { robot.links[1].parts![1] = { kind: "bracket", style: "u", width: 0.06, height: 0.05, depth: 0.04, thickness: 0.08 }; }, "$.links[1].parts[1].thickness");
  // camera
  expectInvalid((robot) => { robot.links[2].parts![0] = { kind: "camera", boardWidth: 0.001, boardHeight: 0.03, lensRadius: 0.01 }; }, "$.links[2].parts[0].boardWidth");
  // gripper
  expectInvalid((robot) => { robot.links[2].parts![0] = { kind: "gripper", fingerLength: 0.05, width: 0.06, opening: 0.5 }; }, "$.links[2].parts[0].opening");
  // screw / standoff
  expectInvalid((robot) => { robot.links[0].parts![0] = { kind: "screw", length: 0.001, radius: 5 }; }, "$.links[0].parts[0].radius");
  expectInvalid((robot) => { robot.links[0].parts![0] = { kind: "standoff", length: 0.02, radius: 5 }; }, "$.links[0].parts[0].radius");
  // valid add-ons are accepted
  const withExtras = cloneRobotFixture(PAN_TILT_2DOF);
  withExtras.links[0].parts = [
    { kind: "plate", size: [0.12, 0.12, 0.008], holes: "grid", cornerRadius: 0.003 },
    { kind: "standoff", length: 0.01, radius: 0.0025, material: "brass", origin: [0.04, 0.04, 0.008] },
    { kind: "screw", length: 0.01, material: "steel", origin: [-0.04, -0.04, 0.008], rotationDeg: [0, 0, 45] },
  ];
  assert.equal(safeParseRoboticsProject(withExtras).success, true);
});

test("accepts a link with both parts and legacy geometry, rejects neither", () => {
  const both = cloneRobotFixture(PAN_TILT_2DOF);
  both.links[0].geometry = [{ kind: "box", size: [0.1, 0.1, 0.01] }];
  assert.equal(safeParseRoboticsProject(both).success, true);
  const neither = cloneRobotFixture(PAN_TILT_2DOF);
  delete neither.links[0].parts;
  const result = safeParseRoboticsProject(neither);
  assert.equal(result.success, false);
  if (!result.success) assert.ok(result.issues.some((issue) => issue.path === "$.links[0].parts" && issue.code === "required"));
});

test("validates optional joint servoHardware overrides", () => {
  const robot = cloneRobotFixture(PAN_TILT_2DOF);
  robot.joints[0].servoHardware = { model: "mg996r", horn: "double", flip: true };
  assert.equal(safeParseRoboticsProject(robot).success, true);
  expectInvalid((r) => { r.joints[0].servoHardware = { model: "sg99" }; }, "$.joints[0].servoHardware.model");
  expectInvalid((r) => { r.joints[0].servoHardware = { horn: "triple" }; }, "$.joints[0].servoHardware.horn");
  expectInvalid((r) => { r.joints[0].servoHardware = { flip: "yes" }; }, "$.joints[0].servoHardware.flip");
  expectInvalid((r) => { r.joints[0].servoHardware = { extra: true }; }, "$.joints[0].servoHardware.extra");
});

test("rejects bad joint fields, limits, axis, and actuator", () => {
  expectInvalid((robot) => { robot.joints[0].type = "prismatic"; }, "$.joints[0].type");
  expectInvalid((robot) => { robot.joints[0].limits = { minDeg: 10, maxDeg: 10 }; }, "minDeg must be less than maxDeg");
  expectInvalid((robot) => { robot.joints[0].limits = { minDeg: -400, maxDeg: 10 }; }, "$.joints[0].limits.minDeg");
  expectInvalid((robot) => { robot.joints[0].limits = { minDeg: 0, maxDeg: 400 }; }, "$.joints[0].limits.maxDeg");
  expectInvalid((robot) => { robot.joints[0].homeDeg = 999; }, "$.joints[0].homeDeg");
  expectInvalid((robot) => { robot.joints[0].axis = [0, 0, 0]; }, "$.joints[0].axis");
  expectInvalid((robot) => { robot.joints[0].origin = [0, 0]; }, "$.joints[0].origin");
  expectInvalid((robot) => { robot.joints[0].actuator!.direction = 0; }, "$.joints[0].actuator.direction");
  expectInvalid((robot) => { robot.joints[0].actuator!.componentId = ""; }, "$.joints[0].actuator.componentId");
  expectInvalid((robot) => { robot.joints[0].actuator!.offsetDeg = 9999; }, "$.joints[0].actuator.offsetDeg");
});

test("homeDeg must lie within joint limits", () => {
  const robot = cloneRobotFixture(PAN_TILT_2DOF);
  robot.joints[1].limits = { minDeg: -45, maxDeg: 45 };
  robot.joints[1].homeDeg = 90;
  const result = safeParseRoboticsProject(robot);
  assert.equal(result.success, false);
  if (!result.success) {
    assert.ok(result.issues.some((issue) => issue.path === "$.joints[1].homeDeg" && /within the joint limits/.test(issue.message)));
  }
});

test("rejects duplicate joint ids and too many joints", () => {
  expectInvalid((robot) => { robot.joints[1].id = robot.joints[0].id; }, "$.joints[1].id");
  expectInvalid((robot) => {
    robot.joints = Array.from({ length: ROBOTICS_LIMITS.maxJoints + 1 }, (_, index) => ({
      id: `j${index}`, name: "J", type: "revolute", parentLinkId: "base", childLinkId: "yaw_stage",
      origin: [0, 0, 0], axis: [0, 0, 1], limits: { minDeg: -90, maxDeg: 90 }, homeDeg: 0,
    }));
  }, "$.joints");
});

test("rejects invalid trees: unknown link, self joint, shared child, cycles", () => {
  expectInvalid((robot) => { robot.joints[0].childLinkId = "missing"; }, "unknown link");
  expectInvalid((robot) => { robot.joints[0].parentLinkId = "yaw_stage"; }, "cannot connect a link to itself");
  expectInvalid((robot) => {
    robot.joints.push({
      id: "second_parent", name: "Second", type: "revolute", parentLinkId: "base", childLinkId: "head",
      origin: [0, 0, 0], axis: [0, 0, 1], limits: { minDeg: -90, maxDeg: 90 }, homeDeg: 0,
    });
  }, "child of more than one joint");
  expectInvalid((robot) => {
    robot.joints[0].parentLinkId = "head";
    robot.joints[1].parentLinkId = "yaw_stage";
  }, "not connected to the root");
});

test("multiple roots and disconnected links are rejected", () => {
  const robot = cloneRobotFixture(PAN_TILT_2DOF);
  robot.joints = [];
  const result = safeParseRoboticsProject(robot);
  assert.equal(result.success, false);
  if (!result.success) assert.ok(result.issues.some((issue) => /exactly one root link/.test(issue.message)));

  const disconnected = cloneRobotFixture(PAN_TILT_2DOF);
  disconnected.links.push({ id: "island", name: "Island", parts: [{ kind: "plate", size: [0.05, 0.05, 0.01] }] });
  const disconnectedResult = safeParseRoboticsProject(disconnected);
  assert.equal(disconnectedResult.success, false);
  if (!disconnectedResult.success) {
    assert.ok(disconnectedResult.issues.some((issue) => /exactly one root link|not connected to the root/.test(issue.message)));
  }
});

test("a robot with zero joints is structurally valid (single static link)", () => {
  const robot: RoboticsProject = {
    schemaVersion: 1,
    name: "Static block",
    links: [{ id: "base", name: "Base", parts: [{ kind: "plate", size: [0.1, 0.1, 0.01] }] }],
    joints: [],
  };
  assert.equal(safeParseRoboticsProject(robot).success, true);
});
