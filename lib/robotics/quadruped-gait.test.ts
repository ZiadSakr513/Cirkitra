import assert from "node:assert/strict";
import test from "node:test";
import loadMujoco from "@mujoco/mujoco";

import { resolveBoardPin } from "../circuit/boards.ts";
import type { CircuitProject } from "../circuit/types.ts";
import { QUADRUPED_8DOF, QUADRUPED_MICRO_8DOF } from "./fixtures.ts";
import {
  QUADRUPED_WALK_GAIT,
  applyQuadrupedWalkSketch,
  buildQuadrupedWalkSketch,
  requestsForwardLocomotion,
} from "./quadruped-gait.ts";
import type { RoboticsProject } from "./schema.ts";
import { RobotPhysicsSession, type MujocoRuntime } from "./simulation.ts";
import { ArduinoSimulator, compileArduinoSketch } from "../simulator/index.ts";

const mujoco = await loadMujoco();
const runtime = mujoco as unknown as MujocoRuntime;

function wiredQuadrupedCircuit(robot: RoboticsProject, servoType: string): CircuitProject {
  const servoIds = robot.joints.map((joint) => joint.actuator!.componentId);
  const pins = ["D9", "D10", "D11", "D12", "D2", "D3", "D4", "D5"];
  const components: CircuitProject["components"] = [
    { id: "uno", type: "arduino-uno", label: "Arduino Uno", x: 0, y: 0 },
    ...servoIds.map((id, index) => ({
      id,
      type: servoType,
      label: `${id} servo`,
      x: 100 + index * 20,
      y: 100,
      properties: { angle: 90 },
    })),
  ];
  const connections: CircuitProject["connections"] = [];
  let wireId = 1;
  servoIds.forEach((id, index) => {
    connections.push({
      id: `wire-${wireId++}`,
      from: { componentId: "uno", pin: pins[index]! },
      to: { componentId: id, pin: "SIG" },
    });
    connections.push({
      id: `wire-${wireId++}`,
      from: { componentId: "uno", pin: "5V" },
      to: { componentId: id, pin: "VCC" },
    });
    connections.push({
      id: `wire-${wireId++}`,
      from: { componentId: "uno", pin: index % 2 === 0 ? "GND" : "GND2" },
      to: { componentId: id, pin: "GND" },
    });
  });
  return {
    schemaVersion: 1,
    id: "quadruped-walk-test",
    name: "Quadruped walk test",
    description: "",
    board: "arduino-uno",
    components,
    connections,
    code: "",
    robotics: structuredClone(robot),
  } as CircuitProject;
}

function runtimePinToJoint(circuit: CircuitProject, robot: RoboticsProject): Map<number, string> {
  const map = new Map<number, string>();
  for (const joint of robot.joints) {
    const componentId = joint.actuator!.componentId;
    const wire = circuit.connections.find((connection) =>
      (connection.from.componentId === componentId && connection.from.pin === "SIG")
      || (connection.to.componentId === componentId && connection.to.pin === "SIG"));
    assert.ok(wire, `SIG wire for ${componentId}`);
    const boardEndpoint = wire.from.componentId === componentId ? wire.to : wire.from;
    const runtimePin = resolveBoardPin("arduino-uno", boardEndpoint.pin);
    assert.notEqual(runtimePin, undefined);
    map.set(runtimePin!, joint.id);
  }
  return map;
}

test("detects forward walk requests without matching controls or backward edits", () => {
  for (const prompt of [
    "make the robot move forward",
    "make robot freaking move forward",
    "make it walk forward",
    "walk forward",
    "make the quadruped walk",
    "start walking",
  ]) {
    assert.equal(requestsForwardLocomotion(prompt), true, prompt);
  }
  for (const prompt of [
    "add potentiometers for each servo bruh",
    "make the robot move backward",
    "add a button that makes the robot move forward",
    "rename the elbow pot label",
    "blink an LED every second",
  ]) {
    assert.equal(requestsForwardLocomotion(prompt), false, prompt);
  }
});

test("builds and compiles a deterministic quadruped walk sketch and installs it on the project", () => {
  const robot = structuredClone(QUADRUPED_MICRO_8DOF);
  const circuit = wiredQuadrupedCircuit(robot, "sg90-servo");
  const built = buildQuadrupedWalkSketch(robot, circuit);
  assert.equal(built.ok, true, built.ok ? "" : built.reason);
  if (!built.ok) return;
  assert.equal(built.program.samples, QUADRUPED_WALK_GAIT.samples);
  assert.ok(built.program.code.includes("#include <Servo.h>"));
  assert.equal((built.program.code.match(/\.attach\(/g) ?? []).length, 8);
  assert.equal((built.program.code.match(/\.write\(/g) ?? []).length, 8 * QUADRUPED_WALK_GAIT.samples);
  const writes = [...built.program.code.matchAll(/\.write\((\d+)\)/g)].map((match) => Number(match[1]));
  assert.ok(writes.every((angle) => Number.isInteger(angle) && angle >= 0 && angle <= 180), "all servo commands are valid angles");
  const compiled = compileArduinoSketch(built.program.code, "arduino-uno");
  assert.deepEqual(compiled.diagnostics.filter((diagnostic) => diagnostic.severity === "error"), []);

  const applied = applyQuadrupedWalkSketch(circuit, "make the robot move forward");
  assert.equal(applied.applied, true);
  assert.equal(applied.project.code, built.program.code);
  assert.match(applied.note ?? "", /walk cycle/i);

  const unsupported = buildQuadrupedWalkSketch(structuredClone(QUADRUPED_8DOF), wiredQuadrupedCircuit(structuredClone(QUADRUPED_8DOF), "sg90-servo"));
  assert.equal(unsupported.ok, true, "the same gait code generator works for the larger 8-DOF geometry");
});

test("the generated Arduino sketch walks the micro SG90 quadruped forward in live physics", () => {
  const robot = structuredClone(QUADRUPED_MICRO_8DOF);
  const circuit = wiredQuadrupedCircuit(robot, "sg90-servo");
  const built = buildQuadrupedWalkSketch(robot, circuit);
  assert.equal(built.ok, true, built.ok ? "" : built.reason);
  if (!built.ok) return;
  assert.equal(built.program.strideMeters > 0, true);

  const simulator = new ArduinoSimulator(built.program.code, { boardId: "arduino-uno", boardComponentId: "uno" });
  simulator.attachProject(circuit);
  simulator.run();
  simulator.advance(0);
  const pinToJoint = runtimePinToJoint(circuit, robot);

  const session = new RobotPhysicsSession(runtime, robot);
  const applyServoSnapshot = () => {
    const snapshot = simulator.getSnapshot();
    assert.equal(snapshot.servos.length, 8, "all eight Servo objects attached");
    const drives: Record<string, { targetDeg: number; enabled: boolean }> = {};
    for (const servo of snapshot.servos) {
      assert.equal(servo.attached, true);
      const jointId = pinToJoint.get(servo.pin);
      assert.ok(jointId, `Servo on pin ${servo.pin} maps to a quadruped joint`);
      const actuator = robot.joints.find((joint) => joint.id === jointId)!.actuator!;
      drives[jointId] = {
        targetDeg: actuator.offsetDeg + actuator.direction * servo.angle,
        enabled: true,
      };
    }
    session.setJointDrives(drives);
  };

  try {
    applyServoSnapshot();
    const initial = session.getSnapshot();
    const x0 = initial.bodies.body!.position[0];
    const y0 = initial.bodies.body!.position[1];
    const z0 = initial.bodies.body!.position[2];
    let maxTilt = 0;
    let minRelativeZ = 0;
    let finalSnapshot = initial;
    for (let elapsedMs = 0; elapsedMs <= 5_000; elapsedMs += 20) {
      if (elapsedMs > 0) {
        simulator.advance(20);
        applyServoSnapshot();
      }
      for (let step = 0; step < 20; step += 1) session.step();
      finalSnapshot = session.getSnapshot();
      const body = finalSnapshot.bodies.body!;
      const tilt = 2 * Math.acos(Math.min(1, Math.abs(body.quaternion[0])));
      maxTilt = Math.max(maxTilt, tilt);
      minRelativeZ = Math.min(minRelativeZ, body.position[2] - z0);
      assert.ok(Number.isFinite(body.position[0]) && Number.isFinite(body.position[2]), "physics state stays finite");
    }
    const finalBody = finalSnapshot.bodies.body!;
    assert.ok(finalBody.position[0] - x0 > 0.15, `quadruped walks forward (+X advance ${(finalBody.position[0] - x0).toFixed(3)} m)`);    assert.ok(Math.abs(finalBody.position[1] - y0) < 0.06, `walk tracks nearly straight (${(finalBody.position[1] - y0).toFixed(3)} m drift)`);
    assert.ok(minRelativeZ > -0.02, `body stays standing (min z delta ${minRelativeZ.toFixed(3)} m)`);
    assert.ok(maxTilt < 0.2, `walk keeps body upright (max tilt ${maxTilt.toFixed(3)} rad)`);
  } finally {
    session.dispose();
  }
});

test("the walk stays upright with 50 ms browser drive updates, jitter, and physics-rate lag", () => {
  const robot = structuredClone(QUADRUPED_MICRO_8DOF);
  const circuit = wiredQuadrupedCircuit(robot, "sg90-servo");
  const built = buildQuadrupedWalkSketch(robot, circuit);
  assert.equal(built.ok, true, built.ok ? "" : built.reason);
  if (!built.ok) return;

  const simulator = new ArduinoSimulator(built.program.code, { boardId: "arduino-uno", boardComponentId: "uno" });
  simulator.attachProject(circuit);
  simulator.run();
  simulator.advance(0);
  const pinToJoint = runtimePinToJoint(circuit, robot);
  const session = new RobotPhysicsSession(runtime, robot);
  const applyServoSnapshot = () => {
    const drives: Record<string, { targetDeg: number; enabled: boolean }> = {};
    for (const servo of simulator.getSnapshot().servos) {
      const jointId = pinToJoint.get(servo.pin);
      if (!jointId) continue;
      const actuator = robot.joints.find((joint) => joint.id === jointId)!.actuator!;
      drives[jointId] = { targetDeg: actuator.offsetDeg + actuator.direction * servo.angle, enabled: true };
    }
    session.setJointDrives(drives);
  };
  let randomState = 7;
  const random = () => {
    randomState = (randomState * 1664525 + 1013904223) >>> 0;
    return randomState / 0xffffffff;
  };
  try {
    applyServoSnapshot();
    const initial = session.getSnapshot();
    const x0 = initial.bodies.body!.position[0];
    const z0 = initial.bodies.body!.position[2];
    let maxTilt = 0;
    let minRelativeZ = 0;
    let nextDriveUpdateMs = 0;
    let elapsedMs = 0;
    let physicsCarry = 0;
    const frameMs = 16.67;
    for (let frame = 0; frame < Math.ceil(8_000 / frameMs); frame += 1) {
      simulator.advance(frameMs);
      elapsedMs += frameMs;
      if (elapsedMs >= nextDriveUpdateMs) {
        applyServoSnapshot();
        nextDriveUpdateMs = elapsedMs + 50 + (random() * 2 - 1) * 25;
      }
      physicsCarry += frameMs * 0.85;
      const steps = Math.floor(physicsCarry);
      physicsCarry -= steps;
      for (let step = 0; step < steps; step += 1) {
        session.step();
        const snapshot = session.getSnapshot();
        const body = snapshot.bodies.body!;
        const tilt = 2 * Math.acos(Math.min(1, Math.abs(body.quaternion[0])));
        maxTilt = Math.max(maxTilt, tilt);
        minRelativeZ = Math.min(minRelativeZ, body.position[2] - z0);
        assert.ok(tilt < 0.25, `browser-like timing keeps body upright (tilt ${tilt.toFixed(3)} rad at ${elapsedMs.toFixed(0)} ms)`);
        assert.ok(Number.isFinite(body.position[0]) && Number.isFinite(body.position[2]));
      }
    }
    const finalBody = session.getSnapshot().bodies.body!;
    assert.ok(finalBody.position[0] - x0 > 0.1, `still walks forward with UI update lag (+X advance ${(finalBody.position[0] - x0).toFixed(3)} m)`);
    assert.ok(minRelativeZ > -0.02, `body stays standing (min z delta ${minRelativeZ.toFixed(3)} m)`);
    assert.ok(maxTilt < 0.2, `max tilt stays low (${maxTilt.toFixed(3)} rad)`);
  } finally {
    session.dispose();
  }
});
