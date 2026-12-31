import assert from "node:assert/strict";
import test from "node:test";
import loadMujoco from "@mujoco/mujoco";

import { resolveRobotJointDrives } from "./bindings.ts";
import { compileRobotToMjcf } from "./compiler.ts";
import { ROVER_2WD, ROVER_4WD } from "./fixtures.ts";
import { safeParseRoboticsProject, type RoboticsProject } from "./schema.ts";
import { RobotPhysicsSession, type MujocoRuntime } from "./simulation.ts";
import { validateGeneratedRobot } from "./ai/validate.ts";
import type { CircuitProject } from "../circuit/types.ts";
import type { SimulatorSnapshot } from "../simulator/types.ts";

const mujoco = await loadMujoco();
const runtime = mujoco as unknown as MujocoRuntime;

function roverCircuit(motorIds: string[]): CircuitProject {
  return {
    schemaVersion: 1,
    id: "rover-circuit",
    name: "Rover circuit",
    description: "",
    board: "arduino-uno",
    components: [
      { id: "uno", type: "arduino-uno", label: "Arduino Uno", x: 0, y: 0 },
      ...motorIds.map((id, index) => ({ id, type: "dc-motor", label: id, x: 100 + index * 30, y: 100 })),
    ],
    connections: [],
    code: "",
  } as unknown as CircuitProject;
}

function motorSnapshot(states: Record<string, { powered: boolean; direction: "forward" | "reverse" | "brake" | "coast"; speed: number }>): SimulatorSnapshot {
  return {
    servos: [],
    componentStates: Object.fromEntries(
      Object.entries(states).map(([id, state]) => [id, { type: "dc-motor", ...state }]),
    ),
  } as unknown as SimulatorSnapshot;
}

test("mobile rover fixtures parse with free roots and compile freejoint keyframes", () => {
  for (const robot of [ROVER_2WD, ROVER_4WD]) {
    const parsed = safeParseRoboticsProject(robot);
    assert.equal(parsed.success, true, `${robot.name}: ${parsed.success ? "" : parsed.issues.map((issue) => `${issue.path} ${issue.message}`).join("; ")}`);
    assert.equal(robot.mobile, true);
    const compiled = compileRobotToMjcf(robot);
    assert.equal(compiled.metadata.mobile, true);
    assert.match(compiled.xml, /<freejoint name="free_root"\/>/);
    assert.equal(compiled.metadata.homeQposRad.length, 7 + robot.joints.length);
    assert.equal(compiled.metadata.homeQposRad[3], 1, "free root keyframe quaternion is identity");
  }
});

test("DC motor wheel bindings resolve forward/reverse/coast/unpowered states", () => {
  const project = roverCircuit(["left_motor", "right_motor"]);
  const forward = resolveRobotJointDrives(
    ROVER_2WD,
    project,
    motorSnapshot({
      left_motor: { powered: true, direction: "forward", speed: 1 },
      right_motor: { powered: true, direction: "forward", speed: 1 },
    }),
  );
  assert.equal(forward.joints.left_wheel_joint?.status, "active");
  assert.equal(forward.joints.left_wheel_joint?.drive, "dcMotor");
  assert.equal(forward.drives.left_wheel_joint?.enabled, true);
  assert.equal(forward.drives.left_wheel_joint?.targetVelocityDegPerSec, 240);
  assert.equal(forward.drives.right_wheel_joint?.targetVelocityDegPerSec, 240);

  const reverse = resolveRobotJointDrives(
    ROVER_2WD,
    project,
    motorSnapshot({
      left_motor: { powered: true, direction: "reverse", speed: 0.5 },
      right_motor: { powered: true, direction: "forward", speed: 0.5 },
    }),
  );
  assert.equal(reverse.drives.left_wheel_joint?.targetVelocityDegPerSec, -120);
  assert.equal(reverse.drives.right_wheel_joint?.targetVelocityDegPerSec, 120);

  const coast = resolveRobotJointDrives(
    ROVER_2WD,
    project,
    motorSnapshot({
      left_motor: { powered: true, direction: "coast", speed: 0 },
      right_motor: { powered: false, direction: "forward", speed: 1 },
    }),
  );
  assert.equal(coast.joints.left_wheel_joint?.status, "active");
  assert.equal(coast.drives.left_wheel_joint?.enabled, false);
  assert.equal(coast.joints.right_wheel_joint?.status, "unpowered");
  assert.equal(coast.drives.right_wheel_joint?.enabled, false);
});

test("2WD rover drives straight on DC motors and turns with differential drive", () => {
  const project = roverCircuit(["left_motor", "right_motor"]);
  const straightBindings = resolveRobotJointDrives(
    ROVER_2WD,
    project,
    motorSnapshot({
      left_motor: { powered: true, direction: "forward", speed: 1 },
      right_motor: { powered: true, direction: "forward", speed: 1 },
    }),
  );
  const straight = new RobotPhysicsSession(runtime, ROVER_2WD, { drives: straightBindings.drives });
  try {
    for (let step = 0; step < 1000; step += 1) straight.step();
    const snapshot = straight.getSnapshot();
    const chassis = snapshot.bodies.chassis!;
    assert.ok(snapshot.contacts > 0, "wheels/caster touch the floor");
    assert.ok(chassis.position[0] > 0.08, `rover should move +X, got x=${chassis.position[0].toFixed(3)}`);
    assert.ok(Math.abs(chassis.position[1]) < 0.02, "straight drive stays on heading");
    assert.ok(Math.abs(chassis.position[2]) < 0.03, "chassis stays near floor height");
    assert.ok(Math.abs(chassis.quaternion[2]) < 0.05 && Math.abs(chassis.quaternion[1]) < 0.05, "no tilt/yaw on straight drive");
  } finally {
    straight.dispose();
  }

  const turnBindings = resolveRobotJointDrives(
    ROVER_2WD,
    project,
    motorSnapshot({
      left_motor: { powered: true, direction: "reverse", speed: 1 },
      right_motor: { powered: true, direction: "forward", speed: 1 },
    }),
  );
  const turn = new RobotPhysicsSession(runtime, ROVER_2WD, { drives: turnBindings.drives });
  try {
    for (let step = 0; step < 800; step += 1) turn.step();
    const snapshot = turn.getSnapshot();
    const quaternion = snapshot.bodies.chassis!.quaternion;
    const yaw = Math.atan2(2 * (quaternion[0] * quaternion[3] + quaternion[1] * quaternion[2]), 1 - 2 * (quaternion[2] * quaternion[2] + quaternion[3] * quaternion[3]));
    assert.ok(Math.abs(yaw) > 0.25, `differential drive should yaw the rover, got ${yaw.toFixed(3)} rad`);
  } finally {
    turn.dispose();
  }
});

test("rover fixtures validate through the generator contract with DC motor circuits", async () => {
  const cases: Array<[RoboticsProject, CircuitProject, string]> = [
    [ROVER_2WD, roverCircuit(["left_motor", "right_motor"]), "Create a 2WD DC motor rover"],
    [ROVER_4WD, roverCircuit(["front_left_motor", "front_right_motor", "rear_left_motor", "rear_right_motor"]), "Create a 4WD robot rover"],
  ];
  for (const [robot, circuitProject, prompt] of cases) {
    const result = await validateGeneratedRobot(robot, { circuitProject, prompt });
    assert.equal(result.ok, true, `${robot.name}: ${result.ok ? "" : JSON.stringify(result.issues)}`);
  }
  const wrongMotor = await validateGeneratedRobot(ROVER_2WD, {
    circuitProject: circuitFromServoOnly(),
    prompt: "Create a 2WD DC motor rover",
    skipPhysicsProbe: true,
  });
  assert.equal(wrongMotor.ok, false);
  if (!wrongMotor.ok) {
    assert.ok(wrongMotor.issues.some((issue) => /not a dc-motor component/.test(issue)), JSON.stringify(wrongMotor.issues));
  }
});

function circuitFromServoOnly(): CircuitProject {
  return {
    schemaVersion: 1,
    id: "servo-circuit",
    name: "Servo circuit",
    description: "",
    board: "arduino-uno",
    components: [
      { id: "uno", type: "arduino-uno", label: "Arduino Uno", x: 0, y: 0 },
      { id: "left_motor", type: "servo", label: "Wrong actuator", x: 100, y: 100 },
      { id: "right_motor", type: "servo", label: "Wrong actuator 2", x: 130, y: 100 },
    ],
    connections: [],
    code: "",
  } as unknown as CircuitProject;
}

test("4WD rover drives straight with four DC motors", () => {
  const project = roverCircuit(["front_left_motor", "front_right_motor", "rear_left_motor", "rear_right_motor"]);
  const bindings = resolveRobotJointDrives(
    ROVER_4WD,
    project,
    motorSnapshot({
      front_left_motor: { powered: true, direction: "forward", speed: 1 },
      front_right_motor: { powered: true, direction: "forward", speed: 1 },
      rear_left_motor: { powered: true, direction: "forward", speed: 1 },
      rear_right_motor: { powered: true, direction: "forward", speed: 1 },
    }),
  );
  assert.equal(bindings.activeCount, 4);
  const session = new RobotPhysicsSession(runtime, ROVER_4WD, { drives: bindings.drives });
  try {
    for (let step = 0; step < 1000; step += 1) session.step();
    const snapshot = session.getSnapshot();
    assert.ok(snapshot.bodies.chassis!.position[0] > 0.08, "4WD moves forward");
    assert.ok(snapshot.contacts > 0);
  } finally {
    session.dispose();
  }
});
