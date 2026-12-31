import assert from "node:assert/strict";
import test from "node:test";

import { createRoboticsArmDemoProject } from "./demo-project.ts";
import {
  SERVO_ELECTRICAL_DEFAULTS,
  brownoutFloorFor,
  createRobotElectricalTrackerState,
  evaluateRobotElectrical,
  evaluateServoElectrical,
  resolveRobotElectricalSupplies,
} from "./electrical.ts";
import { ARM_3DOF } from "./fixtures.ts";
import { resolveServoSpec } from "./servos.ts";
import type { SimulatorSnapshot } from "../simulator/types.ts";

const MG996R = resolveServoSpec("mg996r");
const degrees = (value: number) => (value * Math.PI) / 180;

function servoInput(overrides: Partial<Parameters<typeof evaluateServoElectrical>[0]> = {}) {
  return evaluateServoElectrical({
    spec: MG996R,
    supplyAvailable: true,
    supplyVoltageV: 5,
    enabled: true,
    targetErrorDeg: 0,
    torqueNm: 0,
    angularVelocityRadPerSec: 0,
    ...overrides,
  });
}

test("supply voltage scales torque and speed, with weak taper and brownout cut-off", () => {
  const rated = servoInput();
  assert.equal(rated.status, "ok");
  assert.equal(rated.torqueScale, 1);
  assert.equal(rated.speedScale, 1);
  assert.equal(rated.availableTorqueNm, MG996R.maxTorqueNm);
  assert.equal(rated.availableSpeedDegPerSec, MG996R.noLoadSpeedDegPerSec);
  assert.equal(rated.brownoutFloorV, 4);
  assert.equal(brownoutFloorFor(MG996R), 4);

  const weak = servoInput({ supplyVoltageV: 4.4 });
  assert.equal(weak.status, "weak-supply");
  assert.equal(weak.flags.weakSupply, true);
  assert.equal(weak.flags.brownout, false);
  assert.ok(Math.abs(weak.torqueScale - 0.44) < 1e-9);
  assert.ok(Math.abs(weak.speedScale - 0.44) < 1e-9);
  assert.ok(Math.abs(weak.availableTorqueNm - 0.92 * 0.44) < 1e-9);
  assert.ok(Math.abs(weak.availableSpeedDegPerSec - 360 * 0.44) < 1e-9);

  for (const voltage of [4, 3.5, 2]) {
    const brownout = servoInput({ supplyVoltageV: voltage });
    assert.equal(brownout.status, "brownout", `${voltage} V should brown out`);
    assert.equal(brownout.flags.brownout, true);
    assert.equal(brownout.flags.weakSupply, true);
    assert.equal(brownout.torqueScale, 0);
    assert.equal(brownout.speedScale, 0);
    assert.equal(brownout.availableTorqueNm, 0);
    assert.equal(brownout.currentA, 0);
  }

  const boosted = servoInput({ supplyVoltageV: 6 });
  assert.equal(boosted.status, "ok");
  assert.ok(Math.abs(boosted.torqueScale - 1.2) < 1e-9);
  assert.ok(Math.abs(boosted.availableTorqueNm - 0.92 * 1.2) < 1e-9);

  for (const overrides of [
    { enabled: false },
    { supplyAvailable: false },
    { supplyVoltageV: null },
    { supplyVoltageV: Number.NaN },
  ]) {
    const off = servoInput(overrides);
    assert.equal(off.status, "off");
    assert.equal(off.torqueScale, 0);
    assert.equal(off.currentA, 0);
    assert.equal(off.flags.brownout, false);
  }
});

test("servo current blends no-load, holding, load-proportional, and stall current", () => {
  const ratedSpeedRad = degrees(MG996R.noLoadSpeedDegPerSec);
  const freeRun = servoInput({ angularVelocityRadPerSec: ratedSpeedRad });
  assert.ok(Math.abs(freeRun.speedFraction - 1) < 1e-9);
  assert.ok(Math.abs(freeRun.currentA - MG996R.noLoadCurrentA) < 1e-9);
  assert.equal(freeRun.flags.overCurrent, false);

  const holding = servoInput();
  assert.ok(Math.abs(holding.currentA - MG996R.holdingCurrentA) < 1e-9);

  const halfTorque = servoInput({ torqueNm: MG996R.maxTorqueNm * 0.5, targetErrorDeg: 30 });
  assert.ok(Math.abs(halfTorque.currentA - MG996R.stallCurrentA * 0.5) < 1e-9);
  assert.equal(halfTorque.flags.stallCandidate, false, "half torque is below saturation");

  const halfSpeedHalfTorque = servoInput({
    torqueNm: MG996R.maxTorqueNm * 0.5,
    angularVelocityRadPerSec: ratedSpeedRad * 0.5,
  });
  assert.ok(Math.abs(halfSpeedHalfTorque.currentA - (MG996R.noLoadCurrentA * 0.5 + MG996R.stallCurrentA * 0.5)) < 1e-9);

  const stalled = servoInput({ torqueNm: MG996R.maxTorqueNm, targetErrorDeg: 30 });
  assert.ok(Math.abs(stalled.currentA - MG996R.stallCurrentA) < 1e-9);
  assert.equal(stalled.flags.overCurrent, true);
  assert.equal(stalled.flags.stallCandidate, true);
  assert.equal(stalled.status, "over-current");

  const moving = servoInput({
    torqueNm: MG996R.maxTorqueNm,
    angularVelocityRadPerSec: degrees(SERVO_ELECTRICAL_DEFAULTS.stallSpeedDegPerSec * 4),
    targetErrorDeg: 30,
  });
  assert.equal(moving.flags.stallCandidate, false, "moving fast at saturation is not a stall");

  const atTarget = servoInput({
    torqueNm: MG996R.maxTorqueNm,
    angularVelocityRadPerSec: 0,
    targetErrorDeg: 1,
  });
  assert.equal(atTarget.flags.stallCandidate, false, "tiny error near target is not a stall");

  const weakStall = servoInput({ supplyVoltageV: 4.4, torqueNm: MG996R.maxTorqueNm * 0.44, targetErrorDeg: 30 });
  assert.ok(Math.abs(weakStall.currentA - MG996R.stallCurrentA * 0.44) < 1e-9);
  assert.equal(weakStall.flags.overCurrent, false, "reduced-voltage stall draws less current");
  assert.equal(weakStall.flags.stallCandidate, true);
});

test("stall duration accumulates and brownout latches without mutating prior tracker state", () => {
  const robot = structuredClone(ARM_3DOF);
  const drives = { elbow: { targetDeg: 20, enabled: true } };
  const sample = (time: number, overrides: { voltage?: number; torqueNm?: number; omega?: number; angleDeg?: number; targetDeg?: number } = {}) => ({
    simTimeSec: time,
    joints: {
      elbow: {
        angleDeg: overrides.angleDeg ?? 90,
        targetDeg: overrides.targetDeg ?? 20,
        torqueNm: overrides.torqueNm ?? 0.92,
        angularVelocityRadPerSec: overrides.omega ?? 0,
        enabled: true,
      },
    },
  });
  let tracker = createRobotElectricalTrackerState();
  const evaluate = (time: number, overrides: Parameters<typeof sample>[1] = {}) => {
    const suppliesNow = { elbow: { available: true, voltageV: overrides.voltage ?? 5 } };
    const result = evaluateRobotElectrical({ robot, drives, supplies: suppliesNow, telemetry: sample(time, overrides), tracker });
    tracker = result.tracker;
    return result;
  };

  const initial = evaluate(0);
  assert.equal(initial.readings.elbow.status, "over-current");
  assert.equal(initial.readings.elbow.flags.stalled, false);
  assert.equal(initial.readings.elbow.flags.overCurrent, true);
  assert.ok(initial.warnings.some((warning) => warning.code === "ROBOT_SERVO_OVERCURRENT"));
  assert.ok(!initial.warnings.some((warning) => warning.code === "ROBOT_SERVO_STALL"));
  assert.deepEqual(initial.loads.find((load) => load.componentId === "servo_elbow"), {
    componentId: "servo_elbow",
    currentA: 2.5,
    status: "over-current",
    stalled: false,
    overCurrent: true,
    brownout: false,
    weakSupply: false,
    availableTorqueNm: 0.92,
  });
  const snapshotBefore = JSON.stringify(initial.tracker);

  const beforeThreshold = evaluate(0.1);
  assert.equal(beforeThreshold.readings.elbow.flags.stalled, false);
  assert.ok(Math.abs(beforeThreshold.readings.elbow.stallDurationSec - 0.1) < 1e-9);

  const stalled = evaluate(0.3);
  assert.equal(stalled.readings.elbow.status, "stalled");
  assert.equal(stalled.readings.elbow.flags.stalled, true);
  assert.equal(stalled.readings.elbow.flags.overCurrent, true);
  assert.match(stalled.warnings.find((warning) => warning.code === "ROBOT_SERVO_STALL")?.message ?? "", /0\.30 s/);
  assert.equal(JSON.stringify(initial.tracker), snapshotBefore, "prior tracker state stays immutable");

  const released = evaluate(0.4, { torqueNm: 0.1, omega: degrees(30) });
  assert.equal(released.readings.elbow.flags.stalled, false);
  assert.equal(released.readings.elbow.flags.stallCandidate, false);
  assert.equal(released.warnings.some((warning) => warning.code === "ROBOT_SERVO_STALL"), false);

  const brownout = evaluate(1.0, { voltage: 3.5, torqueNm: 0.5 });
  assert.equal(brownout.readings.elbow.status, "brownout");
  assert.equal(brownout.readings.elbow.torqueScale, 0);
  assert.equal(brownout.readings.elbow.currentA, 0);
  assert.equal(brownout.loads.find((load) => load.componentId === "servo_elbow")?.brownout, true);
  assert.ok(brownout.warnings.some((warning) => warning.code === "ROBOT_SERVO_BROWNOUT"));
  assert.ok(brownout.tracker.brownoutUntilSec.elbow >= 1.25 - 1e-9);

  const latched = evaluate(1.1, { voltage: 5, torqueNm: 0.2 });
  assert.equal(latched.readings.elbow.status, "brownout");
  assert.equal(latched.readings.elbow.flags.brownout, true);
  assert.equal(latched.readings.elbow.torqueScale, 0);
  assert.equal(latched.readings.elbow.currentA, 0);
  assert.ok(latched.warnings.some((warning) => warning.code === "ROBOT_SERVO_BROWNOUT"));

  const recovered = evaluate(1.3, { voltage: 5, torqueNm: 0.2 });
  assert.equal(recovered.readings.elbow.status, "ok");
  assert.equal(recovered.readings.elbow.flags.brownout, false);
  assert.equal(recovered.readings.elbow.torqueScale, 1);

  const weak = evaluate(1.4, { voltage: 4.5, torqueNm: 0.2 });
  assert.equal(weak.readings.elbow.status, "weak-supply");
  assert.equal(weak.readings.elbow.flags.weakSupply, true);
  assert.ok(Math.abs(weak.readings.elbow.torqueScale - 0.5625) < 1e-9);
  assert.ok(weak.warnings.some((warning) => warning.code === "ROBOT_WEAK_SUPPLY"));
  assert.ok(weak.totalCurrentA > 0);
});

test("supply resolution follows binding status and measured servo terminal voltage", () => {
  const project = createRoboticsArmDemoProject();
  const robot = project.robotics!;
  const snapshot = {
    componentStates: {
      servo_waist: { type: "sg90-servo", powered: true, readings: { voltage: 4.4 } },
      servo_shoulder: { type: "mg996r-servo", powered: true, readings: { voltage: 5.1 } },
      servo_elbow: { type: "mg996r-servo", powered: false, readings: { voltage: 0 } },
    },
  } as unknown as SimulatorSnapshot;
  const bindings = {
    waist: { status: "active" },
    shoulder: { status: "active" },
    elbow: { status: "unpowered" },
  };
  const supplies = resolveRobotElectricalSupplies(robot, project, snapshot, bindings);
  assert.deepEqual(supplies.waist, { available: true, voltageV: 4.4 });
  assert.deepEqual(supplies.shoulder, { available: true, voltageV: 5.1 });
  assert.deepEqual(supplies.elbow, { available: false, voltageV: 0 });

  // Without a binding map, the component's powered flag is authoritative.
  const unbound = resolveRobotElectricalSupplies(robot, project, snapshot, null);
  assert.equal(unbound.waist.available, true);
  assert.equal(unbound.elbow.available, false);

  // An active binding with no measured voltage falls back to the board rail/spec.
  const emptySnapshot = { componentStates: {} } as unknown as SimulatorSnapshot;
  const fallback = resolveRobotElectricalSupplies(robot, project, emptySnapshot, bindings);
  assert.equal(fallback.waist.available, true);
  assert.ok(fallback.waist.voltageV > 0);
});
