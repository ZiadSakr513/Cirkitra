import assert from "node:assert/strict";
import test from "node:test";

import { MultiBoardSimulator } from "../simulator/multi-board.ts";
import type { SimulatorSnapshot } from "../simulator/types.ts";
import type { CircuitProject } from "../circuit/types.ts";
import { safeParseCircuitProject } from "../circuit/schema.ts";
import { resolveRobotJointDrives } from "./bindings.ts";
import { createRoboticsArmDemoProject } from "./demo-project.ts";
import { ARM_3DOF, cloneRobotFixture } from "./fixtures.ts";
import { resolveGripperOpenFraction, type RoboticsProject } from "./schema.ts";

function simulate(project: CircuitProject, advanceMs = 120): SimulatorSnapshot {
  const simulator = new MultiBoardSimulator(project.code);
  simulator.attachProject(project);
  simulator.run();
  simulator.advance(0);
  simulator.advance(advanceMs);
  return simulator.getSnapshot();
}

function withPotValues(project: CircuitProject, values: Record<string, number>): CircuitProject {
  return {
    ...project,
    components: project.components.map((component) =>
      component.type === "potentiometer" && values[component.id] !== undefined
        ? { ...component, properties: { ...component.properties, value: values[component.id] } }
        : component),
  };
}

function withoutWire(project: CircuitProject, wireId: string): CircuitProject {
  return { ...project, connections: project.connections.filter((wire) => wire.id !== wireId) };
}

test("gripper opening fractions map servo angles linearly with configurable closed/open angles", () => {
  assert.equal(resolveGripperOpenFraction({}, 0), 0);
  assert.equal(resolveGripperOpenFraction({}, 90), 0.5);
  assert.equal(resolveGripperOpenFraction({}, 180), 1);
  assert.equal(resolveGripperOpenFraction({ closedAngleDeg: 20, openAngleDeg: 160 }, 20), 0);
  assert.equal(resolveGripperOpenFraction({ closedAngleDeg: 20, openAngleDeg: 160 }, 90), 0.5);
  assert.equal(resolveGripperOpenFraction({ closedAngleDeg: 20, openAngleDeg: 160 }, 200), 1);
  assert.equal(resolveGripperOpenFraction({ closedAngleDeg: 160, openAngleDeg: 20 }, 20), 1);
});

test("demo project bindings resolve active drives and map pot positions through the sketch", () => {
  const project = createRoboticsArmDemoProject();
  const robot = project.robotics as RoboticsProject;
  assert.ok(robot, "demo project carries the robot model");
  assert.equal(robot.joints.length, 3);
  const parsed = safeParseCircuitProject(project);
  assert.equal(parsed.success, true, parsed.success ? "" : parsed.issues.map((issue) => issue.message).join("; "));

  const homeSnapshot = simulate(project);
  assert.equal(homeSnapshot.status, "running");
  assert.equal(homeSnapshot.servos.length, 3);
  assert.ok(homeSnapshot.servos.every((servo) => servo.attached && servo.angle === 90));

  const home = resolveRobotJointDrives(robot, project, homeSnapshot);
  assert.equal(home.totalCount, 3);
  assert.equal(home.activeCount, 3);
  for (const [jointId, expected] of Object.entries({
    waist: { targetDeg: 0, servoAngleDeg: 90, servoPin: 9 },
    shoulder: { targetDeg: 0, servoAngleDeg: 90, servoPin: 10 },
    elbow: { targetDeg: 90, servoAngleDeg: 90, servoPin: 11 },
  })) {
    const binding = home.joints[jointId];
    assert.ok(binding);
    assert.equal(binding.status, "active", jointId);
    assert.equal(binding.enabled, true, jointId);
    assert.equal(binding.targetDeg, expected.targetDeg, jointId);
    assert.equal(binding.servoAngleDeg, expected.servoAngleDeg, jointId);
    assert.equal(binding.servoPin, expected.servoPin, jointId);
    assert.equal(binding.componentLabel, jointId === "waist" ? "Waist servo" : jointId === "shoulder" ? "Shoulder servo" : "Elbow servo");
    assert.deepEqual(home.drives[jointId], { targetDeg: expected.targetDeg, enabled: true });
  }

  const movedProject = withPotValues(project, { pot_waist: 75, pot_shoulder: 25, pot_elbow: 100 });
  const moved = resolveRobotJointDrives(robot, movedProject, simulate(movedProject));
  assert.equal(moved.joints.waist.servoAngleDeg, 135);
  assert.equal(moved.joints.waist.targetDeg, 45);
  assert.equal(moved.joints.shoulder.servoAngleDeg, 45);
  assert.equal(moved.joints.shoulder.targetDeg, -45);
  assert.equal(moved.joints.elbow.servoAngleDeg, 180);
  assert.equal(moved.joints.elbow.targetDeg, 140, "servo command clamps to the joint limit");
  assert.equal(moved.activeCount, 3);

  const lowProject = withPotValues(project, { pot_waist: 0 });
  const low = resolveRobotJointDrives(robot, lowProject, simulate(lowProject));
  assert.equal(low.joints.waist.servoAngleDeg, 0);
  assert.equal(low.joints.waist.targetDeg, -90);
});

test("actuator direction, offset, and an individually unpowered servo are resolved per joint", () => {
  const project = createRoboticsArmDemoProject();
  const robot = cloneRobotFixture(ARM_3DOF);
  const shoulder = robot.joints.find((joint) => joint.id === "shoulder")!;
  shoulder.actuator = { ...shoulder.actuator!, direction: -1, offsetDeg: 90 };
  const movedProject = withPotValues(project, { pot_shoulder: 75 });
  const moved = resolveRobotJointDrives(robot, movedProject, simulate(movedProject));
  assert.equal(moved.joints.shoulder.servoAngleDeg, 135);
  assert.equal(moved.joints.shoulder.targetDeg, -45);

  // Remove only the waist servo's supply wire: its signal is still wired and
  // its sketch command still exists, but torque must be disabled for it alone.
  const unpoweredProject = withoutWire(project, "wire-servo-waist-vcc");
  const snapshot = simulate(unpoweredProject);
  assert.equal(snapshot.componentStates.servo_waist?.powered, false);
  assert.equal(snapshot.componentStates.servo_shoulder?.powered, true);
  const resolved = resolveRobotJointDrives(robot, unpoweredProject, snapshot);
  assert.equal(resolved.joints.waist.status, "unpowered");
  assert.equal(resolved.joints.waist.enabled, false);
  assert.equal(resolved.joints.waist.servoAngleDeg, 90, "sketch command is still reported");
  assert.deepEqual(resolved.drives.waist, { targetDeg: 0, enabled: false });
  assert.equal(resolved.joints.shoulder.status, "active");
  assert.equal(resolved.joints.elbow.status, "active");
  assert.equal(resolved.activeCount, 2);

  const disabledSupplyProject: CircuitProject = {
    ...project,
    components: project.components.map((component) =>
      component.id === "supply" ? { ...component, properties: { ...component.properties, enabled: false } } : component),
  };
  const disabled = resolveRobotJointDrives(robot, disabledSupplyProject, simulate(disabledSupplyProject));
  assert.equal(disabled.activeCount, 0);
  for (const binding of Object.values(disabled.joints)) {
    assert.equal(binding.status, "unpowered");
    assert.equal(binding.enabled, false);
  }
});

test("unbound, unwired, and not-attached statuses disable torque with clear precedence", () => {
  const project = createRoboticsArmDemoProject();

  // Missing component and non-servo component both resolve to unbound.
  const missingRobot = cloneRobotFixture(ARM_3DOF);
  missingRobot.joints.find((joint) => joint.id === "waist")!.actuator!.componentId = "no_such_servo";
  const missing = resolveRobotJointDrives(missingRobot, project, simulate(project));
  assert.equal(missing.joints.waist.status, "unbound");
  assert.equal(missing.joints.waist.enabled, false);
  assert.deepEqual(missing.drives.waist, { targetDeg: 0, enabled: false });
  assert.equal(missing.activeCount, 2);

  const wrongTypeRobot = cloneRobotFixture(ARM_3DOF);
  wrongTypeRobot.joints.find((joint) => joint.id === "shoulder")!.actuator!.componentId = "pot_waist";
  assert.equal(resolveRobotJointDrives(wrongTypeRobot, project, simulate(project)).joints.shoulder.status, "unbound");

  // SIG not connected to any board pin.
  const unwiredProject = withoutWire(project, "wire-servo-shoulder-sig");
  const unwired = resolveRobotJointDrives(ARM_3DOF, unwiredProject, simulate(unwiredProject));
  assert.equal(unwired.joints.shoulder.status, "unwired");
  assert.equal(unwired.joints.shoulder.enabled, false);
  assert.equal(unwired.joints.shoulder.servoAngleDeg, null);
  assert.equal(unwired.joints.shoulder.targetDeg, 0);
  assert.equal(unwired.activeCount, 2);

  // Signal wired to D10 but sketch no longer calls attach(10).
  const notAttachedProject: CircuitProject = {
    ...project,
    code: project.code.replace("  shoulderServo.attach(10);\n", ""),
  };
  const notAttachedSnapshot = simulate(notAttachedProject);
  assert.ok(notAttachedSnapshot.servos.some((servo) => servo.instance === "shoulderServo" && !servo.attached));
  const notAttached = resolveRobotJointDrives(ARM_3DOF, notAttachedProject, notAttachedSnapshot);
  assert.equal(notAttached.joints.shoulder.status, "not-attached");
  assert.equal(notAttached.joints.shoulder.enabled, false);
  assert.equal(notAttached.activeCount, 2);

  // No project or snapshot also fails safe as unbound.
  const unbound = resolveRobotJointDrives(ARM_3DOF, null, null);
  assert.equal(unbound.activeCount, 0);
  assert.equal(unbound.totalCount, 3);
  assert.ok(Object.values(unbound.joints).every((binding) => binding.status === "unbound" && !binding.enabled));
});

test("generic servo bindings use the board rail and ground-symbol power fallback", () => {
  const project: CircuitProject = {
    schemaVersion: 1,
    id: "generic-servo",
    name: "Generic servo",
    description: "",
    board: "arduino-uno",
    components: [
      { id: "uno", type: "arduino-uno", label: "Arduino Uno", x: 0, y: 0 },
      { id: "arm", type: "servo", label: "Arm servo", x: 200, y: 0 },
      { id: "gnd", type: "ground", label: "Ground", x: 100, y: 100 },
    ],
    connections: [
      { id: "vcc", from: { componentId: "arm", pin: "VCC" }, to: { componentId: "uno", pin: "5V" } },
      { id: "gnd", from: { componentId: "arm", pin: "GND" }, to: { componentId: "gnd", pin: "GND" } },
      { id: "sig", from: { componentId: "arm", pin: "SIG" }, to: { componentId: "uno", pin: "D9" } },
    ],
    code: `#include <Servo.h>
Servo armServo;
void setup() {
  armServo.attach(9);
}
void loop() {
  armServo.write(90);
  delay(20);
}
`,
  };
  const robot = cloneRobotFixture(ARM_3DOF);
  robot.joints[0]!.actuator = { componentId: "arm", direction: 1, offsetDeg: -90, servoModel: "generic" };
  delete robot.joints[1]!.actuator;
  delete robot.joints[2]!.actuator;

  const active = resolveRobotJointDrives(robot, project, simulate(project));
  assert.equal(active.joints.waist?.status, "active");
  assert.equal(active.joints.waist?.enabled, true);
  assert.equal(active.joints.waist?.servoAngleDeg, 90);
  assert.equal(active.joints.waist?.servoPin, 9);
  assert.equal(active.drives.waist?.enabled, true);

  for (const [label, wireId] of [["VCC", "vcc"], ["GND", "gnd"]] as const) {
    const broken: CircuitProject = { ...project, connections: project.connections.filter((wire) => wire.id !== wireId) };
    const resolved = resolveRobotJointDrives(robot, broken, simulate(broken));
    assert.equal(resolved.joints.waist?.status, "unpowered", `${label} removal must disable torque`);
    assert.equal(resolved.joints.waist?.enabled, false);
  }
});

test("passive joints are left out of actuator binding resolution", () => {
  const project = createRoboticsArmDemoProject();
  const robot = cloneRobotFixture(ARM_3DOF);
  delete robot.joints.find((joint) => joint.id === "elbow")!.actuator;
  const resolved = resolveRobotJointDrives(robot, project, simulate(project));
  assert.equal(resolved.totalCount, 2);
  assert.equal(resolved.activeCount, 2);
  assert.equal(resolved.joints.elbow, undefined);
  assert.equal(resolved.drives.elbow, undefined);
});
