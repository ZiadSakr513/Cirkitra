import assert from "node:assert/strict";
import test from "node:test";

import type { CircuitProject } from "../circuit/types.ts";
import { MultiBoardSimulator, solveCircuit } from "../simulator/index.ts";
import type { SimulatorSnapshot } from "../simulator/types.ts";
import {
  homeJointAngles,
  jointTargetAngle,
  resolveJointCommands,
  stepJointAngles,
  type JointCommand,
} from "./bridge.ts";
import { cloneRobotFixture, PAN_TILT_2DOF } from "./fixtures.ts";
import type { RoboticsProject } from "./schema.ts";

function panTiltProject(code: string): CircuitProject {
  return {
    schemaVersion: 1,
    id: "pan-tilt-fixture",
    name: "Pan tilt fixture",
    description: "",
    board: "arduino-uno",
    components: [
      { id: "uno", type: "arduino-uno", label: "Arduino Uno", x: 0, y: 0 },
      { id: "servo1", type: "sg90-servo", label: "Pan servo", x: 320, y: 0, properties: { angle: 90 } },
      { id: "servo2", type: "sg90-servo", label: "Tilt servo", x: 320, y: 150, properties: { angle: 90 } },
      { id: "pot", type: "potentiometer", label: "Potentiometer", x: 100, y: 320, properties: { value: 50, resistance: 10000 } },
    ],
    connections: [
      { id: "w-s1-vcc", from: { componentId: "servo1", pin: "VCC" }, to: { componentId: "uno", pin: "5V" } },
      { id: "w-s1-gnd", from: { componentId: "servo1", pin: "GND" }, to: { componentId: "uno", pin: "GND" } },
      { id: "w-s1-sig", from: { componentId: "servo1", pin: "SIG" }, to: { componentId: "uno", pin: "D9" } },
      { id: "w-s2-vcc", from: { componentId: "servo2", pin: "VCC" }, to: { componentId: "uno", pin: "5V" } },
      { id: "w-s2-gnd", from: { componentId: "servo2", pin: "GND" }, to: { componentId: "uno", pin: "GND2" } },
      { id: "w-s2-sig", from: { componentId: "servo2", pin: "SIG" }, to: { componentId: "uno", pin: "D10" } },
      { id: "w-pot-vcc", from: { componentId: "pot", pin: "VCC" }, to: { componentId: "uno", pin: "5V" } },
      { id: "w-pot-gnd", from: { componentId: "pot", pin: "GND" }, to: { componentId: "uno", pin: "GND3" } },
      { id: "w-pot-sig", from: { componentId: "pot", pin: "SIG" }, to: { componentId: "uno", pin: "A0" } },
    ],
    code,
    robotics: cloneRobotFixture(PAN_TILT_2DOF),
  };
}

const FIXED_SKETCH = `#include <Servo.h>
Servo pan;
Servo tilt;
void setup() {
  pan.attach(9);
  tilt.attach(10);
  pan.write(30);
  tilt.write(120);
}
void loop() {
  delay(20);
}
`;

const POT_SKETCH = `#include <Servo.h>
Servo pan;
Servo tilt;
void setup() {
  pan.attach(9);
  tilt.attach(10);
}
void loop() {
  int v = analogRead(A0);
  int a = map(v, 0, 1023, 30, 150);
  pan.write(a);
  tilt.write(90);
  delay(20);
}
`;

function runSimulator(project: CircuitProject, steps = 60, stepMs = 16): SimulatorSnapshot {
  const simulator = new MultiBoardSimulator(project.code);
  simulator.attachProject(project);
  simulator.run();
  for (let index = 0; index < steps; index += 1) {
    const snapshot = simulator.getSnapshot();
    const solved = solveCircuit(project, snapshot);
    simulator.applyCircuitState({
      digital: solved.digitalInputs,
      analog: solved.analogInputs,
      components: solved.componentStates,
    });
    simulator.advance(stepMs);
  }
  return simulator.getSnapshot();
}

function commandFor(commands: readonly JointCommand[], jointId: string): JointCommand {
  const command = commands.find((item) => item.jointId === jointId);
  assert.ok(command, `missing command for ${jointId}`);
  return command;
}

test("resolves wired powered servos from a real simulator snapshot and maps offsets", () => {
  const project = panTiltProject(FIXED_SKETCH);
  const snapshot = runSimulator(project);
  const robotics = project.robotics!;
  const commands = resolveJointCommands(project, robotics, snapshot);

  const yaw = commandFor(commands, "yaw");
  assert.equal(yaw.active, true);
  assert.equal(yaw.targetDeg, 30); // offset 0, direction 1, servo 30

  const tilt = commandFor(commands, "tilt");
  assert.equal(tilt.active, true);
  assert.equal(tilt.targetDeg, 30); // offset -90, direction 1, servo 120 → 30
});

test("potentiometer input drives the mapped servo angle into the joint target", () => {
  const low = panTiltProject(POT_SKETCH);
  low.components.find((component) => component.id === "pot")!.properties = { value: 0, resistance: 10000 };
  const lowSnapshot = runSimulator(low);
  const lowYaw = commandFor(resolveJointCommands(low, low.robotics!, lowSnapshot), "yaw");
  assert.equal(lowYaw.active, true);
  assert.ok(Math.abs((lowYaw.targetDeg ?? -1) - 30) <= 1, `expected yaw ≈30, got ${lowYaw.targetDeg}`);

  const high = panTiltProject(POT_SKETCH);
  high.components.find((component) => component.id === "pot")!.properties = { value: 100, resistance: 10000 };
  const highSnapshot = runSimulator(high);
  const highCommands = resolveJointCommands(high, high.robotics!, highSnapshot);
  const highYaw = commandFor(highCommands, "yaw");
  assert.equal(highYaw.active, true);
  assert.ok(Math.abs((highYaw.targetDeg ?? -1) - 150) <= 1, `expected yaw ≈150, got ${highYaw.targetDeg}`);
  // tilt writes constant 90 → offset -90 = 0°
  const tilt = commandFor(highCommands, "tilt");
  assert.equal(tilt.active, true);
  assert.ok(Math.abs(tilt.targetDeg ?? 99) <= 0.5, `expected tilt ≈0, got ${tilt.targetDeg}`);
});

test("reports unbound, missing, non-servo, unwired, unattached, and unpowered reasons", () => {
  const project = panTiltProject(FIXED_SKETCH);
  const snapshot = runSimulator(project);
  const baseRobot = cloneRobotFixture(PAN_TILT_2DOF);

  const unboundRobot = cloneRobotFixture(PAN_TILT_2DOF);
  delete unboundRobot.joints[0].actuator;
  assert.equal(commandFor(resolveJointCommands(project, unboundRobot, snapshot), "yaw").reason, "unbound");

  const missingRobot = cloneRobotFixture(PAN_TILT_2DOF);
  missingRobot.joints[0].actuator!.componentId = "does-not-exist";
  const missing = commandFor(resolveJointCommands(project, missingRobot, snapshot), "yaw");
  assert.deepEqual({ active: missing.active, reason: missing.reason }, { active: false, reason: "component-missing" });

  const nonServoRobot = cloneRobotFixture(PAN_TILT_2DOF);
  nonServoRobot.joints[0].actuator!.componentId = "pot";
  assert.equal(commandFor(resolveJointCommands(project, nonServoRobot, snapshot), "yaw").reason, "not-servo");

  const unwired = panTiltProject(FIXED_SKETCH);
  unwired.connections = unwired.connections.filter((wire) => wire.id !== "w-s1-sig");
  const unwiredSnapshot = runSimulator(unwired);
  assert.equal(commandFor(resolveJointCommands(unwired, baseRobot, unwiredSnapshot), "yaw").reason, "servo-not-wired");

  const notAttachedProject = panTiltProject(`#include <Servo.h>
Servo tilt;
void setup() { tilt.attach(10); tilt.write(120); }
void loop() { delay(20); }
`);
  const notAttachedSnapshot = runSimulator(notAttachedProject);
  assert.equal(
    commandFor(resolveJointCommands(notAttachedProject, baseRobot, notAttachedSnapshot), "yaw").reason,
    "servo-not-attached",
  );

  // Simulate a solved snapshot where the servo component lost power while still attached.
  const unpoweredSnapshot: SimulatorSnapshot = {
    ...snapshot,
    componentStates: {
      ...snapshot.componentStates,
      servo1: { ...(snapshot.componentStates.servo1 ?? { type: "servo", powered: false }), powered: false },
    },
  };
  assert.equal(commandFor(resolveJointCommands(project, baseRobot, unpoweredSnapshot), "yaw").reason, "unpowered");
});

test("stepJointAngles: idle snaps to home, running eases without overshoot, paused holds", () => {
  const model = PAN_TILT_2DOF;
  const home = homeJointAngles(model);
  assert.deepEqual(home, { yaw: 90, tilt: 0 });

  const idle = stepJointAngles({
    previous: { yaw: 12, tilt: 45 },
    commands: [{ jointId: "yaw", active: true, targetDeg: 30 }, { jointId: "tilt", active: true, targetDeg: -30 }],
    model,
    elapsedSeconds: 0.016,
    status: "idle",
  });
  assert.deepEqual(idle, { yaw: 90, tilt: 0 });

  const commands: JointCommand[] = [
    { jointId: "yaw", active: true, targetDeg: 30 },
    { jointId: "tilt", active: true, targetDeg: -30 },
  ];
  // 240 deg/s × 0.016 s = 3.84° per step
  const first = stepJointAngles({ previous: home, commands, model, elapsedSeconds: 0.016, playbackSpeed: 1, status: "running" });
  assert.ok(Math.abs(first.yaw - (90 - 3.84)) < 1e-9, `yaw first step ${first.yaw}`);
  assert.ok(Math.abs(first.tilt - (0 - 3.84)) < 1e-9, `tilt first step ${first.tilt}`);

  // Eventual approach terminates exactly at target with no overshoot.
  let angles: Record<string, number> = { ...home };
  let sawNegativeOvershoot = false;
  for (let step = 0; step < 100; step += 1) {
    const next = stepJointAngles({ previous: angles, commands, model, elapsedSeconds: 0.016, status: "running" });
    if ((angles.yaw > 30 && next.yaw < 30) || (angles.tilt > -30 && next.tilt < -30)) sawNegativeOvershoot = true;
    angles = next;
  }
  assert.equal(sawNegativeOvershoot, false);
  assert.deepEqual(angles, { yaw: 30, tilt: -30 });

  const paused = stepJointAngles({
    previous: { yaw: 50, tilt: 25 },
    commands,
    model,
    elapsedSeconds: 0.05,
    status: "paused",
  });
  assert.deepEqual(paused, { yaw: 50, tilt: 25 });
  for (const status of ["error", "completed"] as const) {
    const held = stepJointAngles({ previous: { yaw: 50, tilt: 25 }, commands, model, elapsedSeconds: 0.05, status });
    assert.deepEqual(held, { yaw: 50, tilt: 25 });
  }
});

test("stepJointAngles: clamps to limits, honors speed, caps delta, holds on missing command", () => {
  const model = PAN_TILT_2DOF;
  const commands: JointCommand[] = [{ jointId: "yaw", active: true, targetDeg: 999 }];
  const single = stepJointAngles({
    previous: { yaw: 90, tilt: 40 },
    commands,
    model,
    elapsedSeconds: 0.016,
    status: "running",
  });
  assert.ok(single.yaw > 90 && single.yaw <= 180, `yaw moved but within limits: ${single.yaw}`);
  assert.equal(single.tilt, 40, "inactive joint holds");

  // Reaching the limit stops exactly at it.
  let angles = { ...single };
  for (let step = 0; step < 100; step += 1) {
    angles = stepJointAngles({ previous: angles, commands, model, elapsedSeconds: 0.05, status: "running" });
  }
  assert.equal(angles.yaw, 180);

  // Playback speed doubles the per-step movement.
  const speed1 = stepJointAngles({ previous: { yaw: 90, tilt: 0 }, commands: [{ jointId: "yaw", active: true, targetDeg: 30 }], model, elapsedSeconds: 0.01, playbackSpeed: 1, status: "running" });
  const speed2 = stepJointAngles({ previous: { yaw: 90, tilt: 0 }, commands: [{ jointId: "yaw", active: true, targetDeg: 30 }], model, elapsedSeconds: 0.01, playbackSpeed: 2, status: "running" });
  assert.ok(Math.abs((90 - speed1.yaw) * 2 - (90 - speed2.yaw)) < 1e-9);

  // Very large elapsed is bounded by the 0.05 s frame cap (12° max at 240°/s).
  const capped = stepJointAngles({ previous: { yaw: 90, tilt: 0 }, commands: [{ jointId: "yaw", active: true, targetDeg: 30 }], model, elapsedSeconds: 10, status: "running" });
  assert.ok(Math.abs(90 - capped.yaw - 12) < 1e-9, `capped step ${capped.yaw}`);

  // Missing/NaN previous falls back to home; non-finite speed falls back to 1.
  const nanPrevious = stepJointAngles({ previous: { yaw: Number.NaN, tilt: Number.NaN }, commands: [{ jointId: "yaw", active: true, targetDeg: 30 }], model, elapsedSeconds: 0.016, playbackSpeed: Number.NaN, status: "running" });
  assert.ok(Math.abs(nanPrevious.yaw - (90 - 3.84)) < 1e-9);
  assert.equal(nanPrevious.tilt, 0);
});

test("jointTargetAngle maps and clamps arbitrary servo angles", () => {
  const tilt = PAN_TILT_2DOF.joints[1];
  assert.equal(jointTargetAngle(tilt, 0), -90);
  assert.equal(jointTargetAngle(tilt, 90), 0);
  assert.equal(jointTargetAngle(tilt, 180), 90);
  const yaw = PAN_TILT_2DOF.joints[0];
  assert.equal(jointTargetAngle(yaw, 0), 0);
  assert.equal(jointTargetAngle(yaw, 180), 180);
  const negativeOffset = cloneRobotFixture(PAN_TILT_2DOF) as RoboticsProject;
  negativeOffset.joints[0].limits = { minDeg: -90, maxDeg: 90 };
  negativeOffset.joints[0].actuator = { componentId: "servo1", direction: -1, offsetDeg: 90 };
  negativeOffset.joints[0].homeDeg = 0;
  assert.equal(jointTargetAngle(negativeOffset.joints[0], 0), 90);
  assert.equal(jointTargetAngle(negativeOffset.joints[0], 180), -90);
});
