import assert from "node:assert/strict";
import test from "node:test";
import loadMujoco from "@mujoco/mujoco";

import { compileRobotToMjcf } from "./compiler.ts";
import { PHASE9_FIXTURES, CARTESIAN_3DOF, SCARA_4DOF, TWIN_ARM_TURRET } from "./fixtures.ts";
import { linkAabb, computeLinkPhysical } from "./parts.ts";
import { safeParseRoboticsProject, ROBOTICS_SCHEMA_VERSION, type RoboticsProject, type Vec3 } from "./schema.ts";
import { RobotPhysicsSession, type MujocoRuntime } from "./simulation.ts";
import { probeRobotPhysics, validateGeneratedRobot } from "./ai/validate.ts";
import type { CircuitProject } from "../circuit/types.ts";

const mujoco = await loadMujoco();
const runtime = mujoco as unknown as MujocoRuntime;

function distanceToAabb(point: Vec3, box: { min: Vec3; max: Vec3 }): number {
  let squared = 0;
  for (let axis = 0; axis < 3; axis += 1) {
    const delta = point[axis] < box.min[axis]
      ? box.min[axis] - point[axis]
      : point[axis] > box.max[axis]
        ? point[axis] - box.max[axis]
        : 0;
    squared += delta * delta;
  }
  return Math.sqrt(squared);
}

const CONTINUOUS_TURNTABLE: RoboticsProject = {
  schemaVersion: ROBOTICS_SCHEMA_VERSION,
  name: "Continuous Turntable",
  links: [
    {
      id: "base",
      name: "Base",
      parts: [
        { kind: "plate", size: [0.2, 0.2, 0.012], material: "plastic", origin: [0, 0, 0.006] },
        { kind: "disc", radius: 0.045, thickness: 0.01, holes: "center", material: "aluminum", origin: [0, 0, 0.017] },
      ],
    },
    {
      id: "platter",
      name: "Continuous platter",
      parts: [
        { kind: "disc", radius: 0.09, thickness: 0.012, holes: "boltCircle", material: "aluminum", origin: [0, 0, 0.006] },
        { kind: "disc", radius: 0.02, thickness: 0.02, material: "steel", origin: [0, 0, 0.022] },
      ],
    },
  ],
  joints: [
    {
      id: "spin",
      name: "Continuous spin",
      type: "continuous",
      parentLinkId: "base",
      childLinkId: "platter",
      origin: [0, 0, 0.022],
      axis: [0, 0, 1],
      homeDeg: 0,
      damping: 0.02,
      armature: 0.01,
      frictionLoss: 0.005,
      actuator: { componentId: "servo_spin", direction: 1, offsetDeg: -90, servoModel: "generic" },
    },
  ],
};

test("Phase 9A proof fixtures parse, compile and keep joints connected to link geometry", () => {
  for (const robot of [...PHASE9_FIXTURES, CONTINUOUS_TURNTABLE]) {
    const parsed = safeParseRoboticsProject(robot);
    assert.equal(parsed.success, true, `${robot.name}: ${parsed.success ? "" : parsed.issues.map((issue) => `${issue.path} ${issue.message}`).join("; ")}`);
    const links = new Map(robot.links.map((link) => [link.id, link]));
    for (const joint of robot.joints) {
      const parent = links.get(joint.parentLinkId)!;
      const child = links.get(joint.childLinkId)!;
      assert.ok(distanceToAabb(joint.origin, linkAabb(parent)) <= 0.0035, `${robot.name}/${joint.id} origin off parent`);
      assert.ok(distanceToAabb([0, 0, 0], linkAabb(child)) <= 0.0035, `${robot.name}/${joint.id} child off frame`);
    }
    const compiled = compileRobotToMjcf(robot);
    assert.equal(compiled.metadata.joints.length, robot.joints.length);
  }
});

test("prismatic joints compile as slide joints and continuous joints compile unlimited", () => {
  const cartesian = compileRobotToMjcf(CARTESIAN_3DOF);
  assert.equal(cartesian.metadata.joints.filter((joint) => joint.jointType === "prismatic").length, 3);
  assert.equal((cartesian.xml.match(/type="slide"/g) ?? []).length, 3);
  assert.ok(cartesian.metadata.joints.every((joint) => joint.limitsMeters !== null && joint.jointType === "prismatic"));
  assert.ok(cartesian.metadata.joints.every((joint) => joint.actuator?.metersPerDeg && joint.actuator.metersPerDeg > 0));

  const scara = compileRobotToMjcf(SCARA_4DOF);
  assert.equal(scara.metadata.joints.filter((joint) => joint.jointType === "revolute").length, 3);
  assert.equal(scara.metadata.joints.filter((joint) => joint.jointType === "prismatic").length, 1);
  assert.equal((scara.xml.match(/type="slide"/g) ?? []).length, 1);

  const continuous = compileRobotToMjcf(CONTINUOUS_TURNTABLE);
  assert.equal(continuous.metadata.joints[0]?.jointType, "continuous");
  assert.match(continuous.xml, /<joint name="joint_spin" type="hinge" axis="0 0 1" limited="false"/);
});

test("all Phase 9A proof fixtures pass the headless physics probe", async () => {
  for (const robot of [...PHASE9_FIXTURES, CONTINUOUS_TURNTABLE]) {
    const probe = await probeRobotPhysics(robot);
    assert.equal(probe.ok, true, `${robot.name}: ${JSON.stringify(probe.issues)}`);
  }
});

test("Cartesian prismatic axes move to commanded linear targets and hold", () => {
  const session = new RobotPhysicsSession(runtime, CARTESIAN_3DOF, {
    targets: { x_axis: 0.05, y_axis: -0.03, z_axis: 0.05 },
  });
  try {
    for (let step = 0; step < 2000; step += 1) session.step();
    const snapshot = session.getSnapshot();
    assert.equal(snapshot.contacts, 0);
    for (const [id, expected] of [["x_axis", 0.05], ["y_axis", -0.03], ["z_axis", 0.05]] as const) {
      const joint = snapshot.joints[id]!;
      assert.equal(joint.jointType, "prismatic");
      assert.ok(Math.abs((joint.positionMeters ?? 0) - expected) < 0.01, `${id} got ${joint.positionMeters}`);
      assert.ok(Math.abs((joint.targetMeters ?? 0) - expected) < 1e-9);
    }
  } finally {
    session.dispose();
  }
});

test("SCARA prismatic Z-axis moves and Twin-Arm branches move independently", () => {
  const scara = new RobotPhysicsSession(runtime, SCARA_4DOF, {
    targets: { z_axis: 0.055, shoulder: 25, wrist: 45 },
  });
  try {
    for (let step = 0; step < 1800; step += 1) scara.step();
    const snapshot = scara.getSnapshot();
    assert.ok((snapshot.joints.z_axis?.positionMeters ?? 0) > 0.04, "SCARA Z quill should lift");
    assert.ok(Math.abs((snapshot.joints.shoulder?.angleDeg ?? 0) - 25) < 2);
    assert.ok(Math.abs((snapshot.joints.wrist?.angleDeg ?? 0) - 45) < 2);
  } finally {
    scara.dispose();
  }

  const twin = new RobotPhysicsSession(runtime, TWIN_ARM_TURRET, {
    targets: { left_shoulder: 20, right_shoulder: -15 },
  });
  try {
    for (let step = 0; step < 1500; step += 1) twin.step();
    const snapshot = twin.getSnapshot();
    assert.ok(Math.abs((snapshot.joints.left_shoulder?.angleDeg ?? 0) - 20) < 2);
    assert.ok(Math.abs((snapshot.joints.right_shoulder?.angleDeg ?? 0) + 15) < 2);
    assert.equal(snapshot.contacts, 0);
    const poses = new Map(Object.entries(snapshot.bodies).map(([id, body]) => [id, body.position]));
    assert.ok(Math.abs((poses.get("left_arm")?.[0] ?? 0) + 0.08) < 0.02, "left arm stays on its branch");
    assert.ok(Math.abs((poses.get("right_arm")?.[0] ?? 0) - 0.08) < 0.02, "right arm stays on its branch");
  } finally {
    twin.dispose();
  }
});

test("continuous joints rotate past one turn without clamping", () => {
  const session = new RobotPhysicsSession(runtime, CONTINUOUS_TURNTABLE, { targets: { spin: 540 } });
  try {
    for (let step = 0; step < 2000; step += 1) session.step();
    const snapshot = session.getSnapshot();
    assert.equal(snapshot.joints.spin?.jointType, "continuous");
    assert.ok((snapshot.joints.spin?.angleDeg ?? 0) > 400, `continuous spin should exceed 360deg, got ${snapshot.joints.spin?.angleDeg}`);
  } finally {
    session.dispose();
  }
});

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

test("Phase 9A fixtures validate through the AI generator contract with matching circuits", async () => {
  const cases: Array<[RoboticsProject, CircuitProject, string]> = [
    [CARTESIAN_3DOF, circuitFrom([["servo_x", "servo"], ["servo_y", "servo"], ["servo_z", "servo"]]), "Create a 3-axis Cartesian gantry"],
    [SCARA_4DOF, circuitFrom([["servo_waist", "servo"], ["servo_shoulder", "servo"], ["servo_z", "servo"], ["servo_wrist", "servo"]]), "Create a SCARA robot arm"],
    [TWIN_ARM_TURRET, circuitFrom([["servo_waist", "servo"], ["servo_left", "servo"], ["servo_right", "servo"]]), "Create a twin-arm turret robot"],
    [CONTINUOUS_TURNTABLE, circuitFrom([["servo_spin", "servo"]]), "Create a rotating turntable"],
  ];
  for (const [robot, circuitProject, prompt] of cases) {
    const result = await validateGeneratedRobot(robot, { circuitProject, prompt });
    assert.equal(result.ok, true, `${robot.name}: ${result.ok ? "" : JSON.stringify(result.issues)}`);
    if (result.ok) assert.deepEqual(result.robot, robot);
  }
});

test("vertical rails on horizontal prismatic axes are rejected with a rail-orientation repair issue", async () => {
  const bad = structuredClone(CARTESIAN_3DOF);
  const frame = bad.links.find((link) => link.id === "frame")!;
  for (const part of frame.parts) {
    if (part.kind === "rail") delete part.rotationDeg;
  }
  const xCarriage = bad.links.find((link) => link.id === "x_carriage")!;
  for (const part of xCarriage.parts) {
    if (part.kind === "rail") delete part.rotationDeg;
  }
  const circuit = circuitFrom([["servo_x", "servo"], ["servo_y", "servo"], ["servo_z", "servo"]]);
  const result = await validateGeneratedRobot(bad, {
    circuitProject: circuit,
    prompt: "Create a 3-axis Cartesian gantry",
    skipPhysicsProbe: true,
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(
      result.issues.some((issue) => /prismatic axis \[1, 0, 0\].*rail part.*instead of along the joint axis/.test(issue)),
      JSON.stringify(result.issues),
    );
    assert.ok(result.issues.some((issue) => /prismatic axis \[0, 1, 0\].*rail part/.test(issue)), JSON.stringify(result.issues));
  }
  const valid = await validateGeneratedRobot(CARTESIAN_3DOF, {
    circuitProject: circuit,
    prompt: "Create a 3-axis Cartesian gantry",
    skipPhysicsProbe: true,
  });
  assert.equal(valid.ok, true, valid.ok ? "" : JSON.stringify(valid.issues));
});

test("prismatic slides without a guide across travel are rejected as floating carriages", async () => {
  const floating = structuredClone(CARTESIAN_3DOF);
  const yCarriage = floating.links.find((link) => link.id === "y_carriage")!;
  yCarriage.parts = yCarriage.parts.filter((part) => part.kind !== "rail");
  const circuit = circuitFrom([["servo_x", "servo"], ["servo_y", "servo"], ["servo_z", "servo"]]);
  const result = await validateGeneratedRobot(floating, {
    circuitProject: circuit,
    prompt: "Create a 3-axis Cartesian gantry",
    skipPhysicsProbe: true,
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(
      result.issues.some((issue) => /prismatic joint "z_axis" child link "z_tool" detaches from parent "y_carriage".*float in mid-air/.test(issue)),
      JSON.stringify(result.issues),
    );
  }
  // A short guide that only covers home still detaches at the travel limit.
  const shortGuide = structuredClone(CARTESIAN_3DOF);
  const guide = shortGuide.links.find((link) => link.id === "y_carriage")!.parts.find((part) => part.kind === "rail");
  assert.equal(guide?.kind, "rail");
  if (guide?.kind === "rail") guide.length = 0.05;
  const shortResult = await validateGeneratedRobot(shortGuide, {
    circuitProject: circuit,
    prompt: "Create a 3-axis Cartesian gantry",
    skipPhysicsProbe: true,
  });
  assert.equal(shortResult.ok, false);
  if (!shortResult.ok) {
    assert.ok(shortResult.issues.some((issue) => /detaches from parent "y_carriage" at 0\.09 m travel/.test(issue)), JSON.stringify(shortResult.issues));
  }
  const valid = await validateGeneratedRobot(CARTESIAN_3DOF, {
    circuitProject: circuit,
    prompt: "Create a 3-axis Cartesian gantry",
    skipPhysicsProbe: true,
  });
  assert.equal(valid.ok, true, valid.ok ? "" : JSON.stringify(valid.issues));
});

test("wheel, rod and rail parts derive valid physical properties", () => {
  const link = {
    id: "parts",
    name: "New parts",
    parts: [
      { kind: "wheel" as const, radius: 0.035, width: 0.02, material: "rubber" as const, origin: [0, 0, 0.035] as Vec3 },
      { kind: "rod" as const, length: 0.12, radius: 0.006, material: "steel" as const, origin: [0.1, 0, 0.01] as Vec3 },
      { kind: "rail" as const, length: 0.2, width: 0.02, height: 0.012, material: "steel" as const, origin: [-0.1, 0, 0.006] as Vec3 },
    ],
  };
  const physical = computeLinkPhysical(link);
  assert.ok(physical.massKg > 0 && Number.isFinite(physical.massKg));
  assert.ok(Number.isFinite(physical.inertiaKgM2.ixx) && physical.inertiaKgM2.izz > 0);
  const aabb = linkAabb(link);
  assert.ok(aabb.max[2] > 0.03);
});
