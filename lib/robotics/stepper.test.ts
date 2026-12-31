import assert from "node:assert/strict";
import test from "node:test";
import loadMujoco from "@mujoco/mujoco";

import { resolveRobotJointDrives, stepperCumulativeAngleDeg } from "./bindings.ts";
import { validateGeneratedRobot } from "./ai/validate.ts";
import { compileRobotToMjcf } from "./compiler.ts";
import { safeParseRoboticsProject, type RoboticsProject } from "./schema.ts";
import { RobotPhysicsSession, type MujocoRuntime } from "./simulation.ts";
import type { CircuitProject } from "../circuit/types.ts";
import type { SimulatorSnapshot } from "../simulator/types.ts";

const mujoco = await loadMujoco();
const runtime = mujoco as unknown as MujocoRuntime;

const STEPPER_TURNTABLE: RoboticsProject = {
  schemaVersion: 1,
  name: "Stepper Turntable",
  links: [
    {
      id: "base",
      name: "Pedestal base",
      parts: [
        { kind: "plate", size: [0.2, 0.2, 0.012], cornerRadius: 0.008, holes: "corners", material: "aluminum", origin: [0, 0, 0.006] },
        { kind: "disc", radius: 0.06, thickness: 0.012, holes: "boltCircle", material: "aluminum", origin: [0, 0, 0.018] },
      ],
    },
    {
      id: "turntable",
      name: "Turntable platter",
      parts: [
        { kind: "disc", radius: 0.1, thickness: 0.012, teeth: true, holes: "boltCircle", material: "aluminum", origin: [0, 0, 0.006] },
      ],
    },
  ],
  joints: [
    {
      id: "turntable_joint",
      name: "Turntable rotation",
      type: "continuous",
      parentLinkId: "base",
      childLinkId: "turntable",
      origin: [0, 0, 0.024],
      axis: [0, 0, 1],
      homeDeg: 0,
      damping: 0.03,
      armature: 0.01,
      frictionLoss: 0.01,
      actuator: {
        componentId: "stepper-motor",
        drive: "stepper",
        direction: 1,
        offsetDeg: 0,
        servoModel: "generic",
      },
    },
  ],
};

function stepperCircuit(): CircuitProject {
  return {
    schemaVersion: 1,
    id: "stepper-circuit",
    name: "Stepper turntable",
    description: "",
    board: "arduino-uno",
    components: [
      { id: "uno", type: "arduino-uno", label: "Arduino Uno", x: 0, y: 0 },
      { id: "driver", type: "uln2003-stepper-driver", label: "ULN2003", x: 100, y: 0 },
      { id: "stepper-motor", type: "stepper-28byj-48", label: "28BYJ-48", x: 200, y: 0 },
    ],
    connections: [],
    code: "",
  } as unknown as CircuitProject;
}

function stepperSnapshot(powered: boolean, steps: number): SimulatorSnapshot {
  return {
    servos: [],
    componentStates: {
      "stepper-motor": {
        type: "stepper-28byj-48",
        powered,
        readings: { steps, angleDegrees: 0, rpm: 0 },
      },
    },
  } as unknown as SimulatorSnapshot;
}

test("stepper turntable fixture validates through the generator contract and compiles drive motors", async () => {
  const parsed = safeParseRoboticsProject(STEPPER_TURNTABLE);
  assert.equal(parsed.success, true, parsed.success ? "" : JSON.stringify(parsed.issues));
  const compiled = compileRobotToMjcf(STEPPER_TURNTABLE);
  assert.equal(compiled.metadata.joints.length, 1);
  assert.equal(compiled.metadata.joints[0]!.actuator?.componentId, "stepper-motor");
  assert.match(compiled.xml, /<motor name="motor_turntable_joint" joint="joint_turntable_joint"/);

  const result = await validateGeneratedRobot(STEPPER_TURNTABLE, {
    circuitProject: stepperCircuit(),
    prompt: "Create a stepper turntable robot",
  });
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.issues));

  // A stepper motor bound through a default (servo) actuator is inferred as stepper.
  const omittedDrive = structuredClone(STEPPER_TURNTABLE);
  delete (omittedDrive.joints[0]!.actuator as { drive?: string }).drive;
  const inferred = await validateGeneratedRobot(omittedDrive, {
    circuitProject: stepperCircuit(),
    prompt: "Create a stepper turntable robot",
  });
  assert.equal(inferred.ok, true, inferred.ok ? "" : JSON.stringify(inferred.issues));
  if (inferred.ok) {
    assert.equal(inferred.robot.joints[0]!.actuator?.drive, "stepper");
    assert.ok(inferred.warnings.some((warning) => /Set joint "turntable_joint" actuator\.drive to "stepper"/.test(warning)), JSON.stringify(inferred.warnings));
  }

  const wrongCircuit = structuredClone(stepperCircuit());
  wrongCircuit.components = wrongCircuit.components.map((component) =>
    component.id === "stepper-motor" ? { ...component, type: "dc-motor" } : component);
  const rejected = await validateGeneratedRobot(STEPPER_TURNTABLE, {
    circuitProject: wrongCircuit,
    prompt: "Create a stepper turntable robot",
    skipPhysicsProbe: true,
  });
  assert.equal(rejected.ok, false);
  if (!rejected.ok) {
    assert.ok(rejected.issues.some((issue) => /not a stepper motor component/.test(issue)), JSON.stringify(rejected.issues));
  }
});

test("stepper step counts map to cumulative joint angles and drive the physics joint", () => {
  assert.equal(stepperCumulativeAngleDeg({ type: "stepper-28byj-48", properties: {} }, { readings: { steps: 512 } }), 90);
  assert.equal(stepperCumulativeAngleDeg({ type: "nema17-stepper-17hs4401s", properties: {} }, { readings: { steps: 200, microstep: 1 } }), 360);
  assert.equal(stepperCumulativeAngleDeg({ type: "nema17-stepper-17hs4401s", properties: {} }, { readings: { steps: 1600, microstep: 8 } }), 360);
  assert.equal(stepperCumulativeAngleDeg({ type: "stepper-28byj-48", properties: {} }, { readings: {} }), null);

  const circuit = stepperCircuit();
  const active = resolveRobotJointDrives(STEPPER_TURNTABLE, circuit, stepperSnapshot(true, 512));
  assert.equal(active.joints.turntable_joint!.status, "active");
  assert.equal(active.joints.turntable_joint!.drive, "stepper");
  assert.ok(Math.abs(active.drives.turntable_joint!.targetDeg - 90) < 1e-9);
  assert.equal(active.drives.turntable_joint!.enabled, true);

  const unpowered = resolveRobotJointDrives(STEPPER_TURNTABLE, circuit, stepperSnapshot(false, 512));
  assert.equal(unpowered.joints.turntable_joint!.status, "unpowered");
  assert.equal(unpowered.drives.turntable_joint!.enabled, false);
  assert.equal(unpowered.drives.turntable_joint!.targetDeg, 0);

  // Direction -1 mirrors the step angle.
  const reversed = structuredClone(STEPPER_TURNTABLE);
  reversed.joints[0]!.actuator!.direction = -1;
  const mirrored = resolveRobotJointDrives(reversed, circuit, stepperSnapshot(true, 256));
  assert.ok(Math.abs(mirrored.drives.turntable_joint!.targetDeg + 45) < 1e-9);

  const session = new RobotPhysicsSession(runtime, STEPPER_TURNTABLE, { drives: active.drives });
  try {
    for (let step = 0; step < 1200; step += 1) session.step();
    const snapshot = session.getSnapshot();
    assert.ok(Math.abs(snapshot.joints.turntable_joint!.angleDeg - 90) < 4, `turntable follows the stepper angle (got ${snapshot.joints.turntable_joint!.angleDeg.toFixed(1)}°)`);
  } finally {
    session.dispose();
  }
});
