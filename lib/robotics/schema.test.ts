import assert from "node:assert/strict";
import test from "node:test";

import { ARM_3DOF, ARM_4DOF_GRIPPER, PAN_TILT_2DOF, VALID_ROBOT_FIXTURES, cloneRobotFixture } from "./fixtures.ts";
import {
  ROBOTICS_SCHEMA_VERSION,
  RoboticsValidationError,
  parseRoboticsProject,
  safeParseRoboticsProject,
  type RoboticsProject,
} from "./schema.ts";

function failedIssues(value: unknown) {
  const result = safeParseRoboticsProject(value);
  assert.equal(result.success, false);
  return result.success ? [] : result.issues;
}

function singlePlate(overrides: Partial<Extract<RoboticsProject["links"][number]["parts"][number], { kind: "plate" }>> = {}): RoboticsProject {
  return {
    schemaVersion: ROBOTICS_SCHEMA_VERSION,
    name: "Single plate",
    links: [
      {
        id: "base",
        name: "Base",
        parts: [
          {
            kind: "plate",
            size: [0.1, 0.1, 0.02],
            origin: [0, 0, 0.01],
            material: "aluminum",
            ...overrides,
          },
        ],
      },
    ],
    joints: [],
  };
}

test("reference fixtures validate; a grounded single-link robot with no joints is valid", () => {
  for (const fixture of VALID_ROBOT_FIXTURES) {
    const result = safeParseRoboticsProject(fixture);
    assert.equal(result.success, true, `${fixture.name} should validate`);
    if (result.success) assert.deepEqual(result.data, fixture);
  }
  const single = singlePlate();
  assert.equal(safeParseRoboticsProject(single).success, true);
  assert.equal(parseRoboticsProject(single).name, "Single plate");
});

test("rejects malformed top-level objects, versions, names, and unknown fields", () => {
  assert.ok(failedIssues(null).some((issue) => issue.path === "$"));
  assert.ok(failedIssues([]).some((issue) => issue.path === "$"));
  const wrongVersion = { ...singlePlate(), schemaVersion: 2 };
  assert.ok(failedIssues(wrongVersion).some((issue) => issue.code === "unsupported_version" && issue.path === "$.schemaVersion"));
  assert.ok(failedIssues({ ...singlePlate(), name: "" }).some((issue) => issue.path === "$.name"));
  assert.ok(failedIssues({ ...singlePlate(), name: "x".repeat(200) }).some((issue) => issue.path === "$.name"));
  assert.ok(failedIssues({ ...singlePlate(), extra: true }).some((issue) => issue.path === "$.extra"));
  assert.ok(failedIssues({ ...singlePlate(), links: [] }).some((issue) => issue.path === "$.links"));
});

test("rejects invalid link ids, missing parts, duplicate links, and unknown fields", () => {
  const invalidSlug = singlePlate();
  invalidSlug.links[0].id = "Bad Id";
  assert.ok(failedIssues(invalidSlug).some((issue) => issue.path === "$.links[0].id"));

  const missingParts = singlePlate() as unknown as Record<string, unknown>;
  delete ((missingParts.links as Array<Record<string, unknown>>)[0]).parts;
  assert.ok(failedIssues(missingParts).some((issue) => issue.path === "$.links[0].parts"));

  const noParts = singlePlate();
  noParts.links[0].parts = [];
  assert.ok(failedIssues(noParts).some((issue) => issue.path === "$.links[0].parts"));

  const duplicate = singlePlate();
  duplicate.links.push(cloneRobotFixture({ ...singlePlate(), links: [{ ...singlePlate().links[0], parts: [{ kind: "plate", size: [0.05, 0.05, 0.02], origin: [0.2, 0, 0.01] }] }] }).links[0]);
  assert.ok(failedIssues(duplicate).some((issue) => issue.message.includes("Duplicate link id")));

  const unknownLinkField = { ...singlePlate(), links: [{ ...singlePlate().links[0], extra: 1 }] };
  assert.ok(failedIssues(unknownLinkField).some((issue) => issue.path === "$.links[0].extra"));
});

test("rejects malformed parts, invalid materials, and out-of-range geometry", () => {
  const cases: Array<{ label: string; part: Record<string, unknown>; path: string }> = [
    { label: "unknown kind", part: { kind: "cone" }, path: "$.links[0].parts[0].kind" },
    { label: "plate missing size", part: { kind: "plate" }, path: "$.links[0].parts[0].size" },
    { label: "negative plate size", part: { kind: "plate", size: [0.1, -0.1, 0.02] }, path: "$.links[0].parts[0].size[1]" },
    { label: "plate too large", part: { kind: "plate", size: [2, 0.1, 0.02] }, path: "$.links[0].parts[0].size[0]" },
    { label: "corner radius too big", part: { kind: "plate", size: [0.1, 0.05, 0.02], origin: [0, 0, 0.01], cornerRadius: 0.04 }, path: "$.links[0].parts[0].cornerRadius" },
    { label: "disc missing radius", part: { kind: "disc" }, path: "$.links[0].parts[0].radius" },
    { label: "disc bad holes", part: { kind: "disc", radius: 0.02, holes: "hex" }, path: "$.links[0].parts[0].holes" },
    { label: "link missing length", part: { kind: "link" }, path: "$.links[0].parts[0].length" },
    { label: "bracket bad style", part: { kind: "bracket", style: "z" }, path: "$.links[0].parts[0].style" },
    { label: "gripper negative opening", part: { kind: "gripper", opening: -0.01 }, path: "$.links[0].parts[0].opening" },
    { label: "fastener bad style", part: { kind: "fastener", style: "nail" }, path: "$.links[0].parts[0].style" },
    { label: "fastener zero radius", part: { kind: "fastener", style: "screw", radius: 0 }, path: "$.links[0].parts[0].radius" },
    { label: "unknown material", part: { kind: "plate", size: [0.1, 0.1, 0.02], material: "wood" }, path: "$.links[0].parts[0].material" },
    { label: "unknown part field", part: { kind: "plate", size: [0.1, 0.1, 0.02], origin: [0, 0, 0.01], color: "red" }, path: "$.links[0].parts[0].color" },
    { label: "rotation out of range", part: { kind: "plate", size: [0.1, 0.1, 0.02], origin: [0, 0, 0.01], rotationDeg: [0, 900, 0] }, path: "$.links[0].parts[0].rotationDeg[1]" },
  ];
  for (const { label, part, path } of cases) {
    const robot = singlePlate();
    robot.links[0].parts = [part as unknown as RoboticsProject["links"][number]["parts"][number]];
    const issues = failedIssues(robot);
    assert.ok(issues.some((issue) => issue.path === path), `${label}: expected issue at ${path}, got ${JSON.stringify(issues)}`);
  }
});

test("validates physical override fields", () => {
  const base = singlePlate();
  const withOverride = (patch: Record<string, unknown>) => ({ ...base, links: [{ ...base.links[0], ...patch }] });
  assert.equal(safeParseRoboticsProject(withOverride({ massKg: 0.5, centerOfMass: [0.01, 0, 0.02], inertiaDiagonalKgM2: [1e-4, 1e-4, 2e-4], friction: 0.7 })).success, true);
  assert.ok(failedIssues(withOverride({ massKg: 0 })).some((issue) => issue.path === "$.links[0].massKg"));
  assert.ok(failedIssues(withOverride({ centerOfMass: [0, 0] })).some((issue) => issue.path === "$.links[0].centerOfMass"));
  assert.ok(failedIssues(withOverride({ inertiaDiagonalKgM2: [1e-4, -1e-4, 1e-4] })).some((issue) => issue.path === "$.links[0].inertiaDiagonalKgM2[1]"));
  assert.ok(failedIssues(withOverride({ friction: -1 })).some((issue) => issue.path === "$.links[0].friction"));
});

test("rejects malformed joints, bad limits, duplicate bindings, and invalid actuators", () => {
  const invalidJoint = cloneRobotFixture(ARM_3DOF);
  invalidJoint.joints[0].type = "ball" as never;
  (invalidJoint.joints[1] as Extract<(typeof invalidJoint.joints)[number], { type: "revolute" }>).homeDeg = 500;
  invalidJoint.joints[2].axis = [0, 0, 0];
  const issues = failedIssues(invalidJoint);
  assert.ok(issues.some((issue) => issue.path === "$.joints[0].type"));
  assert.ok(issues.some((issue) => issue.path === "$.joints[1].homeDeg"));
  assert.ok(issues.some((issue) => issue.path === "$.joints[2].axis"));

  const badLimits = cloneRobotFixture(ARM_3DOF);
  (badLimits.joints[0] as Extract<(typeof badLimits.joints)[number], { type: "revolute" }>).limits = { minDeg: 90, maxDeg: -90 };
  assert.ok(failedIssues(badLimits).some((issue) => issue.path === "$.joints[0].limits"));

  const duplicateServo = cloneRobotFixture(ARM_3DOF);
  duplicateServo.joints[1].actuator!.componentId = duplicateServo.joints[0].actuator!.componentId;
  assert.ok(failedIssues(duplicateServo).some((issue) => issue.message.includes("already bound")));

  const badActuator = cloneRobotFixture(ARM_3DOF);
  badActuator.joints[0].actuator!.direction = 0 as never;
  badActuator.joints[0].actuator!.offsetDeg = 900;
  badActuator.joints[0].actuator!.maxTorqueNm = 0;
  badActuator.joints[0].actuator!.servoModel = "mega-servo" as never;
  const actuatorIssues = failedIssues(badActuator);
  assert.ok(actuatorIssues.some((issue) => issue.path === "$.joints[0].actuator.direction"));
  assert.ok(actuatorIssues.some((issue) => issue.path === "$.joints[0].actuator.offsetDeg"));
  assert.ok(actuatorIssues.some((issue) => issue.path === "$.joints[0].actuator.maxTorqueNm"));
  assert.ok(actuatorIssues.some((issue) => issue.path === "$.joints[0].actuator.servoModel"));

  const spanTooWide = cloneRobotFixture(PAN_TILT_2DOF);
  const angleJoint = (joint: (typeof spanTooWide.joints)[number]) => joint as Extract<typeof joint, { type: "revolute" }>;
  angleJoint(spanTooWide.joints[0]).limits = { minDeg: -360, maxDeg: 360 };
  angleJoint(spanTooWide.joints[0]).homeDeg = 0;
  assert.ok(failedIssues(spanTooWide).some((issue) => issue.path === "$.joints[0].limits"));
});

test("rejects unknown link references, duplicate parents, multiple roots, and cycles", () => {
  const unknownParent = cloneRobotFixture(ARM_3DOF);
  unknownParent.joints[0].parentLinkId = "missing";
  assert.ok(failedIssues(unknownParent).some((issue) => issue.path === "$.joints[0].parentLinkId"));

  const selfJoint = cloneRobotFixture(ARM_3DOF);
  selfJoint.joints[0].childLinkId = selfJoint.joints[0].parentLinkId;
  assert.ok(failedIssues(selfJoint).some((issue) => issue.path === "$.joints[0].childLinkId"));

  const duplicateChild = cloneRobotFixture(ARM_3DOF);
  duplicateChild.joints[2].childLinkId = "turret";
  duplicateChild.joints[2].parentLinkId = "upper_arm";
  assert.ok(failedIssues(duplicateChild).some((issue) => issue.message.includes("already has parent joint")));

  const twoRoots = cloneRobotFixture(ARM_3DOF);
  twoRoots.links.push({
    id: "extra",
    name: "Extra base",
    parts: [{ kind: "plate", size: [0.08, 0.08, 0.02], origin: [0.3, 0, 0.01] }],
  });
  assert.ok(failedIssues(twoRoots).some((issue) => issue.path === "$.joints" && issue.message.includes("exactly one root")));

  const cycleRobot: RoboticsProject = {
    schemaVersion: ROBOTICS_SCHEMA_VERSION,
    name: "Cycle",
    links: [
      { id: "a", name: "A", parts: [{ kind: "plate", size: [0.1, 0.1, 0.02], origin: [0, 0, 0.01] }] },
      { id: "b", name: "B", parts: [{ kind: "plate", size: [0.1, 0.1, 0.02] }] },
    ],
    joints: [
      { id: "ab", name: "AB", type: "revolute", parentLinkId: "a", childLinkId: "b", origin: [0, 0, 0.02], axis: [0, 0, 1], limits: { minDeg: -90, maxDeg: 90 }, homeDeg: 0 },
      { id: "ba", name: "BA", type: "revolute", parentLinkId: "b", childLinkId: "a", origin: [0, 0, 0.02], axis: [0, 0, 1], limits: { minDeg: -90, maxDeg: 90 }, homeDeg: 0 },
    ],
  };
  assert.ok(failedIssues(cycleRobot).some((issue) => issue.path === "$.joints" && issue.message.includes("no root")));

  const duplicateJoint = cloneRobotFixture(ARM_3DOF);
  duplicateJoint.joints[1].id = duplicateJoint.joints[0].id;
  assert.ok(failedIssues(duplicateJoint).some((issue) => issue.message.includes("Duplicate joint id")));
});

test("requires the single root link to rest on the ground plane", () => {
  const floating = singlePlate({ origin: [0, 0, 0.06] });
  const floatingIssues = failedIssues(floating);
  assert.ok(floatingIssues.some((issue) => issue.path === "$.links[0]" && issue.message.includes("ground plane")));

  const embedded = singlePlate({ origin: [0, 0, -0.02] });
  assert.ok(failedIssues(embedded).some((issue) => issue.path === "$.links[0]" && issue.message.includes("ground plane")));

  const resting = singlePlate({ origin: [0, 0, 0.0105] });
  assert.equal(safeParseRoboticsProject(resting).success, true);
});

test("gripper actuators validate and cannot reuse a joint servo component", () => {
  const robot = cloneRobotFixture(ARM_4DOF_GRIPPER);
  const gripper = robot.links.find((link) => link.id === "wrist")!.parts.find((part) => part.kind === "gripper")!;
  assert.equal(gripper.kind, "gripper");
  if (gripper.kind !== "gripper") return;
  gripper.actuator = { componentId: "servo_gripper", servoModel: "sg90", closedAngleDeg: 10, openAngleDeg: 170 };
  assert.equal(safeParseRoboticsProject(robot).success, true);

  const duplicate = structuredClone(robot);
  const duplicateGripper = duplicate.links.find((link) => link.id === "wrist")!.parts.find((part) => part.kind === "gripper")!;
  if (duplicateGripper.kind === "gripper" && duplicateGripper.actuator) duplicateGripper.actuator.componentId = "servo_wrist";
  assert.ok(failedIssues(duplicate).some((issue) => /already bound/.test(issue.message)));

  const badAngles = structuredClone(robot);
  const badGripper = badAngles.links.find((link) => link.id === "wrist")!.parts.find((part) => part.kind === "gripper")!;
  if (badGripper.kind === "gripper" && badGripper.actuator) badGripper.actuator.openAngleDeg = 10;
  assert.ok(failedIssues(badAngles).some((issue) => /openAngleDeg must differ/.test(issue.message)));
});

test("parseRoboticsProject throws RoboticsValidationError with paths", () => {
  const invalid = singlePlate({ origin: [0, 0, 0.2] });
  assert.throws(
    () => parseRoboticsProject(invalid),
    (error: unknown) => error instanceof RoboticsValidationError && error.issues.some((issue) => issue.path === "$.links[0]"),
  );
});
