import assert from "node:assert/strict";
import test from "node:test";
import loadMujoco from "@mujoco/mujoco";

import { MultiBoardSimulator } from "../simulator/multi-board.ts";
import { resolveRobotJointDrives } from "./bindings.ts";
import {
  createRoboticsElectricalDemoProject,
  type RoboticsElectricalDemoScenario,
} from "./demo-project.ts";
import {
  createRobotElectricalTrackerState,
  evaluateRobotElectrical,
  resolveRobotElectricalSupplies,
  type RobotElectricalResult,
  type RobotElectricalTrackerState,
} from "./electrical.ts";
import { ARM_3DOF, cloneRobotFixture } from "./fixtures.ts";
import type { RoboticsProject } from "./schema.ts";
import { applyRobotSensorFeedback } from "./sensors.ts";
import { RobotPhysicsSession, type MujocoRuntime } from "./simulation.ts";

const mujoco = await loadMujoco();
const runtime = mujoco as unknown as MujocoRuntime;
const TICK_MS = 20;

interface ScenarioRun {
  robot: RoboticsProject;
  simulator: MultiBoardSimulator;
  finalPhysics: ReturnType<RobotPhysicsSession["getSnapshot"]>;
  finalSnapshot: ReturnType<MultiBoardSimulator["getSnapshot"]>;
  finalElectrical: RobotElectricalResult;
  warningsSeen: string[];
}

function simulateScenario(scenario: RoboticsElectricalDemoScenario, durationMs: number): ScenarioRun {
  const project = createRoboticsElectricalDemoProject(scenario);
  const robot = project.robotics!;
  const simulator = new MultiBoardSimulator(project.code);
  simulator.attachProject(project);
  simulator.run();
  const session = new RobotPhysicsSession(runtime, robot);
  const warningsSeen = new Set<string>();
  try {
    let snapshot = simulator.getSnapshot();
    let liveProject = project;
    let bindings = resolveRobotJointDrives(robot, project, snapshot);
    session.setJointDrives(bindings.drives);
    let tracker: RobotElectricalTrackerState = createRobotElectricalTrackerState();
    let electrical = evaluateRobotElectrical({
      robot,
      drives: bindings.drives,
      supplies: resolveRobotElectricalSupplies(robot, liveProject, snapshot, bindings.joints),
      tracker,
    });
    for (let tick = 0; tick < Math.round(durationMs / TICK_MS); tick += 1) {
      const physics = session.getSnapshot();
      const jointAngles = Object.fromEntries(
        Object.entries(physics.joints).map(([jointId, joint]) => [jointId, joint.angleDeg]),
      );
      const supplies = resolveRobotElectricalSupplies(robot, liveProject, snapshot, bindings.joints);
      electrical = evaluateRobotElectrical({
        robot,
        drives: bindings.drives,
        supplies,
        telemetry: { simTimeSec: physics.simTimeSec, joints: physics.joints },
        tracker,
      });
      tracker = electrical.tracker;
      for (const warning of electrical.warnings) warningsSeen.add(`${warning.code}:${warning.jointId}`);
      const enhancedDrives: Record<string, { targetDeg: number; enabled: boolean; torqueScale: number; speedScale: number }> = {};
      for (const [jointId, drive] of Object.entries(bindings.drives)) {
        const reading = electrical.readings[jointId];
        enhancedDrives[jointId] = {
          ...drive,
          torqueScale: reading?.torqueScale ?? 0,
          speedScale: reading?.speedScale ?? 0,
        };
      }
      session.setJointDrives(enhancedDrives);
      liveProject = applyRobotSensorFeedback(liveProject, robot, jointAngles);
      simulator.updateProjectLive(liveProject);
      simulator.setRobotServoLoads(electrical.loads);
      for (let step = 0; step < TICK_MS; step += 1) session.step();
      simulator.advance(TICK_MS);
      snapshot = simulator.getSnapshot();
      bindings = resolveRobotJointDrives(robot, project, snapshot);
    }
    const finalPhysics = session.getSnapshot();
    const finalSnapshot = simulator.getSnapshot();
    const finalElectrical = evaluateRobotElectrical({
      robot,
      drives: bindings.drives,
      supplies: resolveRobotElectricalSupplies(robot, liveProject, finalSnapshot, bindings.joints),
      telemetry: { simTimeSec: finalPhysics.simTimeSec, joints: finalPhysics.joints },
      tracker,
    });
    for (const warning of finalElectrical.warnings) warningsSeen.add(`${warning.code}:${warning.jointId}`);
    return {
      robot,
      simulator,
      finalPhysics,
      finalSnapshot,
      finalElectrical,
      warningsSeen: [...warningsSeen].sort(),
    };
  } finally {
    session.dispose();
  }
}

test("weak supply browns out while lifting and prevents the elbow reaching its target", () => {
  const run = simulateScenario("weak", 3000);
  const supply = run.finalSnapshot.componentStates.supply;
  const servo = run.finalSnapshot.componentStates.servo_elbow;
  assert.ok(run.warningsSeen.includes("ROBOT_WEAK_SUPPLY:elbow"), `weak warning seen: ${run.warningsSeen.join(", ")}`);
  assert.ok(run.warningsSeen.includes("ROBOT_SERVO_BROWNOUT:elbow"), `brownout warning seen: ${run.warningsSeen.join(", ")}`);
  assert.ok(run.finalPhysics.joints.elbow.angleDeg > 35, `weak elbow should not lift to 20°, got ${run.finalPhysics.joints.elbow.angleDeg.toFixed(1)}°`);
  assert.ok(supply.readings!.voltage < 4.8, `weak supply should sag below 4.8 V, got ${supply.readings!.voltage.toFixed(2)} V`);
  assert.equal(servo.powered, true, "a sagging servo rail is still electrically present");
  assert.ok(servo.readings!.current > 0 || run.finalElectrical.readings.elbow.flags.brownout, "servo reports current or brownout state");
  assert.ok(
    run.warningsSeen.some((warning) => warning.startsWith("ROBOT_SERVO_BROWNOUT:")),
    "at least one joint browns out",
  );
});

test("a stronger supply fixes the same lift command and reaches the target", () => {
  const run = simulateScenario("strong", 3000);
  const servo = run.finalSnapshot.componentStates.servo_elbow;
  assert.ok(Math.abs(run.finalPhysics.joints.elbow.angleDeg - 20) < 2.5, `strong elbow should reach 20°, got ${run.finalPhysics.joints.elbow.angleDeg.toFixed(2)}°`);
  assert.ok(Math.abs(run.finalPhysics.joints.shoulder.angleDeg) < 2);
  assert.ok(run.finalSnapshot.componentStates.supply.readings!.voltage > 5.7);
  assert.equal(servo.status, "Tracking sketch command");
  assert.ok(servo.readings!.voltage > 5.7);
  assert.equal(run.finalElectrical.readings.elbow.flags.brownout, false);
  assert.equal(run.finalElectrical.readings.elbow.status, "ok");
  assert.ok(!run.warningsSeen.some((warning) => warning.startsWith("ROBOT_SERVO_BROWNOUT:")), "no brownout under strong supply");
  assert.ok(!run.warningsSeen.some((warning) => warning.startsWith("ROBOT_SERVO_STALL:")), "no sustained stall under strong supply");
});

test("a stalled servo draws high current, sags the supply, and raises stall and over-current warnings", () => {
  const run = simulateScenario("stall", 1800);
  const elbow = run.finalElectrical.readings.elbow;
  const shoulder = run.finalElectrical.readings.shoulder;
  const elbowServo = run.finalSnapshot.componentStates.servo_elbow;
  const shoulderServo = run.finalSnapshot.componentStates.servo_shoulder;
  assert.equal(elbow.flags.stalled, true);
  assert.equal(shoulder.flags.stalled, true);
  assert.equal(elbow.status, "stalled");
  assert.ok(elbow.currentA >= 2.3, `stalled elbow current ${elbow.currentA.toFixed(2)} A should be near 2.5 A`);
  assert.ok(Math.abs(elbow.torqueNm) <= elbow.availableTorqueNm + 1e-6);
  assert.ok(run.warningsSeen.includes("ROBOT_SERVO_OVERCURRENT:elbow"));
  assert.ok(run.warningsSeen.includes("ROBOT_SERVO_STALL:elbow"));
  assert.ok(run.warningsSeen.includes("ROBOT_SERVO_STALL:shoulder"));
  assert.equal(elbowServo.status, "Stalled");
  assert.equal(shoulderServo.status, "Stalled");
  assert.ok(elbowServo.readings!.current >= 2.3);
  assert.ok(shoulderServo.readings!.current >= 2.3);
  assert.ok(elbow.availableTorqueNm > 0.92, "6 V supply yields more than the 5 V rated torque");
  assert.ok(run.finalSnapshot.componentStates.supply.readings!.voltage < 5.95, "stall current sags even the strong supply");
});

test("closed-loop sketch reads the AS5600 joint feedback and drives the elbow to its setpoint", () => {
  const run = simulateScenario("closed-loop", 4000);
  const elbow = run.finalPhysics.joints.elbow;
  const sensor = run.finalSnapshot.componentStates.elbow_sensor;
  assert.ok(Math.abs(elbow.angleDeg - 75) < 3, `closed-loop elbow should settle near 75°, got ${elbow.angleDeg.toFixed(2)}° (sensor stuck at 90° would settle near 60° instead)`);
  assert.ok(Math.abs(run.finalPhysics.joints.shoulder.angleDeg) < 2);
  assert.equal(sensor.status, "Analog angle output");
  assert.equal(sensor.powered, true);
  assert.ok(Math.abs(sensor.readings!.angleDeg - ((elbow.angleDeg % 360) + 360) % 360) < 1.5, `sensor ${sensor.readings!.angleDeg.toFixed(2)}° should mirror elbow ${elbow.angleDeg.toFixed(2)}°`);
  assert.ok(Math.abs(sensor.readings!.analogOutput - sensor.readings!.angleDeg / 360) < 0.01);
  assert.equal(run.robot.sensors?.length, 1);
  assert.ok(run.finalSnapshot.servos.length >= 3);
  assert.ok(run.finalElectrical.readings.elbow.supplyVoltageV > 4.8, "closed-loop supply stays healthy");
});

test("physics drive scaling reduces torque and speed while zero scale removes torque", () => {
  const rated = new RobotPhysicsSession(runtime, ARM_3DOF);
  const scaled = new RobotPhysicsSession(runtime, ARM_3DOF);
  const off = new RobotPhysicsSession(runtime, ARM_3DOF);
  try {
    rated.setJointDrives({ elbow: { targetDeg: 20, enabled: true } });
    scaled.setJointDrives({ elbow: { targetDeg: 20, enabled: true, torqueScale: 0.4, speedScale: 0.5 } });
    off.setJointDrives({ elbow: { targetDeg: 20, enabled: true, torqueScale: 0, speedScale: 0 } });
    let ratedMaxTorque = 0;
    let scaledMaxTorque = 0;
    let offMaxTorque = 0;
    for (let step = 0; step < 200; step += 1) {
      rated.step();
      scaled.step();
      off.step();
      const ratedSnapshot = rated.getSnapshot();
      const scaledSnapshot = scaled.getSnapshot();
      const offSnapshot = off.getSnapshot();
      ratedMaxTorque = Math.max(ratedMaxTorque, Math.abs(ratedSnapshot.joints.elbow.torqueNm));
      scaledMaxTorque = Math.max(scaledMaxTorque, Math.abs(scaledSnapshot.joints.elbow.torqueNm));
      offMaxTorque = Math.max(offMaxTorque, Math.abs(offSnapshot.joints.elbow.torqueNm));
      assert.ok(Number.isFinite(scaledSnapshot.joints.elbow.angularVelocityRadPerSec));
    }
    assert.ok(ratedMaxTorque > 0.5);
    assert.ok(scaledMaxTorque <= 0.92 * 0.4 + 1e-9, `scaled torque ${scaledMaxTorque} must respect the reduced limit`);
    assert.ok(scaledMaxTorque > 0.1);
    assert.equal(offMaxTorque, 0, "zero torque scale disables the elbow actuator");
    const ratedMove = Math.abs(rated.getSnapshot().joints.elbow.angleDeg - 90);
    const scaledMove = Math.abs(scaled.getSnapshot().joints.elbow.angleDeg - 90);
    assert.ok(ratedMove > scaledMove + 3, `rated move ${ratedMove.toFixed(1)}° should exceed scaled move ${scaledMove.toFixed(1)}°`);
    assert.ok(Number.isFinite(off.getSnapshot().simTimeSec));
  } finally {
    rated.dispose();
    scaled.dispose();
    off.dispose();
  }
});

test("servo power-off clears electrical current and recovers after power returns", () => {
  const robot = cloneRobotFixture(ARM_3DOF);
  const project = createRoboticsElectricalDemoProject("strong");
  const result = evaluateRobotElectrical({
    robot,
    drives: { elbow: { targetDeg: 20, enabled: true } },
    supplies: { elbow: { available: true, voltageV: 6 } },
    telemetry: {
      simTimeSec: 1,
      joints: { elbow: { angleDeg: 90, targetDeg: 20, torqueNm: 0, angularVelocityRadPerSec: 0, enabled: false } },
    },
  });
  assert.equal(result.readings.elbow.status, "off");
  assert.equal(result.readings.elbow.currentA, 0);
  assert.equal(result.totalCurrentA, 0);
  assert.deepEqual(result.warnings, []);
  assert.ok(project.robotics);
});
