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
import { ARM_3DOF, GRIPPER_GRASP_TEST, ROVER_2WD } from "./fixtures.ts";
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

test("gripper jaw force drives servo current, stall latching, over-current and brownout", () => {
  const robot = GRIPPER_GRASP_TEST;
  const key = "gripper_lift_carriage_2";
  const evaluate = (
    time: number,
    options: { voltage?: number; jawForceN?: number; openFraction?: number; targetFraction?: number } = {},
    tracker = createRobotElectricalTrackerState(),
  ) => evaluateRobotElectrical({
    robot,
    drives: {},
    supplies: { [key]: { available: true, voltageV: options.voltage ?? 5 } },
    telemetry: {
      simTimeSec: time,
      joints: {},
      grippers: {
        [key]: {
          openFraction: options.openFraction ?? 0.6,
          targetFraction: options.targetFraction ?? 0,
          jawForceN: options.jawForceN ?? 15,
          enabled: true,
        },
      },
    },
    tracker,
  });

  let tracker = createRobotElectricalTrackerState();
  const initial = evaluate(0, {}, tracker);
  tracker = initial.tracker;
  const initialReading = initial.readings[key]!;
  assert.equal(initialReading.deviceKind, "gripper");
  assert.equal(initialReading.gripperKey, key);
  assert.equal(initialReading.flags.overCurrent, true);
  assert.equal(initialReading.flags.stallCandidate, true);
  assert.ok(Math.abs(initialReading.currentA - 0.65) < 1e-9, "SG90 jaw at 15 N saturates stall current");
  assert.ok(initial.warnings.some((warning) => warning.code === "ROBOT_GRIPPER_OVERCURRENT" && warning.gripperKey === key));
  assert.equal(initial.loads.find((load) => load.componentId === "servo_jaws")?.stalled, false);
  assert.ok(initial.totalCurrentA >= 0.65);
  assert.deepEqual(initial.motorLoads, []);

  const before = evaluate(0.1, {}, tracker);
  tracker = before.tracker;
  assert.equal(before.readings[key]!.flags.stalled, false);
  const stalled = evaluate(0.3, {}, tracker);
  tracker = stalled.tracker;
  assert.equal(stalled.readings[key]!.flags.stalled, true);
  assert.equal(stalled.readings[key]!.status, "stalled");
  assert.ok(stalled.warnings.some((warning) => warning.code === "ROBOT_GRIPPER_STALL" && /0\.30 s/.test(warning.message)));
  assert.equal(stalled.loads.find((load) => load.componentId === "servo_jaws")?.stalled, true);

  const released = evaluate(0.4, { jawForceN: 0, openFraction: 1, targetFraction: 1 }, tracker);
  tracker = released.tracker;
  assert.equal(released.readings[key]!.flags.stalled, false);
  assert.equal(released.readings[key]!.flags.overCurrent, false);
  assert.equal(released.warnings.some((warning) => warning.code === "ROBOT_GRIPPER_STALL"), false);

  const weak = evaluate(1.4, { voltage: 4.6, jawForceN: 5 }, createRobotElectricalTrackerState());
  assert.equal(weak.readings[key]!.status, "weak-supply");
  assert.ok(weak.warnings.some((warning) => warning.code === "ROBOT_GRIPPER_WEAK_SUPPLY"));
  assert.ok(weak.readings[key]!.torqueScale < 1 && weak.readings[key]!.torqueScale > 0);

  const brownout = evaluate(2.0, { voltage: 3.8 }, createRobotElectricalTrackerState());
  assert.equal(brownout.readings[key]!.status, "brownout");
  assert.equal(brownout.readings[key]!.torqueScale, 0);
  assert.equal(brownout.readings[key]!.currentA, 0);
  assert.ok(brownout.warnings.some((warning) => warning.code === "ROBOT_GRIPPER_BROWNOUT"));
});

test("supply resolution reads battery droop for DC motors and resolves gripper servo supplies", () => {
  const project = {
    schemaVersion: 1,
    id: "motor-supply",
    name: "Motor supply",
    description: "",
    board: "arduino-uno",
    components: [
      { id: "battery", type: "battery-cell", label: "Battery", x: 0, y: 0, properties: { voltage: 5 } },
      { id: "driver", type: "l293d", label: "L293D", x: 0, y: 0, properties: {} },
      { id: "left_motor", type: "dc-motor", label: "Left", x: 0, y: 0, properties: { currentAtFullDrive: 0.35 } },
      { id: "right_motor", type: "dc-motor", label: "Right", x: 0, y: 0, properties: { currentAtFullDrive: 0.35 } },
      { id: "servo_jaws", type: "sg90-servo", label: "Jaws", x: 0, y: 0, properties: {} },
    ],
    connections: [
      { id: "b1", from: { componentId: "battery", pin: "+" }, to: { componentId: "driver", pin: "VS" }, color: "#000" },
      { id: "m1", from: { componentId: "driver", pin: "OUT1" }, to: { componentId: "left_motor", pin: "+" }, color: "#000" },
      { id: "m2", from: { componentId: "driver", pin: "OUT2" }, to: { componentId: "left_motor", pin: "-" }, color: "#000" },
      { id: "m3", from: { componentId: "driver", pin: "OUT3" }, to: { componentId: "right_motor", pin: "+" }, color: "#000" },
      { id: "m4", from: { componentId: "driver", pin: "OUT4" }, to: { componentId: "right_motor", pin: "-" }, color: "#000" },
    ],
    code: "",
  } as unknown as Parameters<typeof resolveRobotElectricalSupplies>[1];
  const snapshot = {
    componentStates: {
      battery: { type: "battery-cell", powered: true, readings: { voltage: 4.3, current: 0.8, soc: 60 } },
      left_motor: { type: "dc-motor", powered: true, direction: "forward", speed: 1 },
      right_motor: { type: "dc-motor", powered: true, direction: "forward", speed: 1 },
      servo_jaws: { type: "sg90-servo", powered: true, readings: { voltage: 4.9 } },
    },
  } as unknown as SimulatorSnapshot;
  const supplies = resolveRobotElectricalSupplies(
    ROVER_2WD,
    project,
    snapshot,
    { left_wheel_joint: { status: "active" }, right_wheel_joint: { status: "active" } },
  );
  assert.equal(supplies.left_wheel_joint?.available, true);
  assert.ok(Math.abs(supplies.left_wheel_joint!.voltageV - 4.3) < 1e-9, "DC motor sees actual drooped battery voltage");
  assert.equal(supplies.left_wheel_joint?.componentType, "dc-motor");
  assert.equal(supplies.left_wheel_joint?.ratedCurrentA, 0.35);

  const gripperKey = "gripper_lift_carriage_2";
  const gripperSupplies = resolveRobotElectricalSupplies(
    GRIPPER_GRASP_TEST,
    project,
    snapshot,
    {},
    { [gripperKey]: { status: "active" } },
  );
  assert.deepEqual(gripperSupplies[gripperKey], { available: true, voltageV: 4.9 });
  const unbound = resolveRobotElectricalSupplies(
    GRIPPER_GRASP_TEST,
    project,
    snapshot,
    {},
    { [gripperKey]: { status: "unpowered" } },
  );
  assert.deepEqual(unbound[gripperKey], { available: false, voltageV: 0 });

  const evaluated = evaluateRobotElectrical({
    robot: ROVER_2WD,
    drives: {
      left_wheel_joint: { targetDeg: 0, targetVelocityDegPerSec: 240, enabled: true },
      right_wheel_joint: { targetDeg: 0, targetVelocityDegPerSec: 240, enabled: true },
    },
    supplies: {
      left_wheel_joint: supplies.left_wheel_joint!,
      right_wheel_joint: supplies.right_wheel_joint!,
    },
    telemetry: {
      simTimeSec: 0,
      joints: {
        left_wheel_joint: { angleDeg: 0, torqueNm: 0.9, angularVelocityRadPerSec: 0, enabled: true },
        right_wheel_joint: { angleDeg: 0, torqueNm: 0.9, angularVelocityRadPerSec: 0, enabled: true },
      },
    },
    circuit: project,
  });
  assert.equal(evaluated.motorLoads.length, 2);
  for (const load of evaluated.motorLoads) {
    assert.equal(load.driverId, "driver");
    assert.equal(load.supplyPin, "VS");
    assert.equal(load.returnPin, "GND1");
    assert.ok(load.current > 1.3 && load.current <= 1.4, `stalled motor current ${load.current}`);
  }
});

test("DC motor and stepper electrical models use motor current curves and driver load mapping", () => {
  const dcDrives = {
    left_wheel_joint: { targetDeg: 0, enabled: true, targetVelocityDegPerSec: 240 },
    right_wheel_joint: { targetDeg: 0, enabled: true, targetVelocityDegPerSec: 240 },
  };
  const runaway = evaluateRobotElectrical({
    robot: ROVER_2WD,
    drives: dcDrives,
    supplies: {
      left_wheel_joint: { available: true, voltageV: 5, componentType: "dc-motor", ratedCurrentA: 0.2 },
      right_wheel_joint: { available: true, voltageV: 5, componentType: "dc-motor", ratedCurrentA: 0.2 },
    },
    telemetry: {
      simTimeSec: 0,
      joints: {
        left_wheel_joint: { angleDeg: 0, torqueNm: 0, angularVelocityRadPerSec: degrees(240), enabled: true },
        right_wheel_joint: { angleDeg: 0, torqueNm: 0, angularVelocityRadPerSec: degrees(240), enabled: true },
      },
    },
  });
  assert.equal(runaway.readings.left_wheel_joint!.deviceKind, "dcMotor");
  assert.ok(Math.abs(runaway.readings.left_wheel_joint!.currentA - 0.2) < 1e-9, "full-speed no-load draw equals full-drive current");
  assert.equal(runaway.warnings.some((warning) => warning.code === "ROBOT_SERVO_OVERCURRENT"), false);

  const stalled = evaluateRobotElectrical({
    robot: ROVER_2WD,
    drives: dcDrives,
    supplies: {
      left_wheel_joint: { available: true, voltageV: 5, componentType: "dc-motor", ratedCurrentA: 0.2 },
      right_wheel_joint: { available: true, voltageV: 5, componentType: "dc-motor", ratedCurrentA: 0.2 },
    },
    telemetry: {
      simTimeSec: 0,
      joints: {
        left_wheel_joint: { angleDeg: 0, torqueNm: 0.9, angularVelocityRadPerSec: 0, enabled: true },
        right_wheel_joint: { angleDeg: 0, torqueNm: 0.9, angularVelocityRadPerSec: 0, enabled: true },
      },
    },
  });
  assert.ok(Math.abs(stalled.readings.left_wheel_joint!.currentA - 0.8) < 1e-9, "stalled motor draws stall current (4x full-drive)");
  assert.equal(stalled.readings.left_wheel_joint!.flags.overCurrent, true);
  assert.equal(stalled.readings.left_wheel_joint!.flags.stallCandidate, true);
  assert.ok(stalled.warnings.some((warning) => warning.code === "ROBOT_SERVO_OVERCURRENT" && /DC motor/.test(warning.message)));
  assert.equal(stalled.loads.length, 2);

  const stepperRobot = structuredClone(ARM_3DOF);
  stepperRobot.joints[0]!.actuator = {
    componentId: "stepper_motor",
    drive: "stepper",
    direction: 1,
    offsetDeg: 0,
    servoModel: "generic",
  };
  const stepper = evaluateRobotElectrical({
    robot: stepperRobot,
    drives: { waist: { targetDeg: 90, enabled: true } },
    supplies: { waist: { available: true, voltageV: 5, componentType: "stepper-28byj-48", ratedCurrentA: 0.24 } },
    telemetry: {
      simTimeSec: 0,
      joints: { waist: { angleDeg: 0, targetDeg: 90, torqueNm: 1.5, angularVelocityRadPerSec: 0, enabled: true } },
    },
  });
  assert.equal(stepper.readings.waist!.deviceKind, "stepper");
  assert.ok(Math.abs(stepper.readings.waist!.currentA - 0.36) < 1e-9, "stepper stall current is 1.5x rated phase current");
  assert.equal(stepper.readings.waist!.flags.overCurrent, true);
  assert.equal(stepper.readings.waist!.flags.stallCandidate, true);
  const stepperStalled = evaluateRobotElectrical({
    robot: stepperRobot,
    drives: { waist: { targetDeg: 90, enabled: true } },
    supplies: { waist: { available: true, voltageV: 5, componentType: "stepper-28byj-48", ratedCurrentA: 0.24 } },
    telemetry: {
      simTimeSec: 0.3,
      joints: { waist: { angleDeg: 0, targetDeg: 90, torqueNm: 1.5, angularVelocityRadPerSec: 0, enabled: true } },
    },
    tracker: stepper.tracker,
  });
  assert.equal(stepperStalled.readings.waist!.flags.stalled, true);
  assert.ok(stepperStalled.warnings.some((warning) => warning.code === "ROBOT_SERVO_STALL" && /stepper/.test(warning.message)));

  const tinyCircuit: Parameters<typeof evaluateRobotElectrical>[0]["circuit"] = {
    schemaVersion: 1,
    id: "driver-map",
    name: "Driver map",
    description: "",
    board: "arduino-uno",
    components: [
      { id: "uno", type: "arduino-uno", label: "Uno", x: 0, y: 0, properties: {} },
      { id: "driver", type: "uln2003-stepper-driver", label: "ULN2003", x: 0, y: 0, properties: {} },
      { id: "stepper_motor", type: "stepper-28byj-48", label: "28BYJ-48", x: 0, y: 0, properties: {} },
    ],
    connections: [
      { id: "w1", from: { componentId: "driver", pin: "OUT1" }, to: { componentId: "stepper_motor", pin: "A" }, color: "#000" },
      { id: "w2", from: { componentId: "driver", pin: "OUT2" }, to: { componentId: "stepper_motor", pin: "B" }, color: "#000" },
      { id: "w3", from: { componentId: "driver", pin: "OUT3" }, to: { componentId: "stepper_motor", pin: "C" }, color: "#000" },
      { id: "w4", from: { componentId: "driver", pin: "OUT4" }, to: { componentId: "stepper_motor", pin: "D" }, color: "#000" },
    ],
    code: "",
  } as unknown as Parameters<typeof evaluateRobotElectrical>[0]["circuit"];
  const stepperWithCircuit = evaluateRobotElectrical({
    robot: stepperRobot,
    drives: { waist: { targetDeg: 90, enabled: true } },
    supplies: { waist: { available: true, voltageV: 5, componentType: "stepper-28byj-48", ratedCurrentA: 0.24 } },
    telemetry: {
      simTimeSec: 0,
      joints: { waist: { angleDeg: 0, targetDeg: 90, torqueNm: 1.5, angularVelocityRadPerSec: 0, enabled: true } },
    },
    circuit: tinyCircuit,
  });
  const stepperLoad = stepperWithCircuit.loads.find((load) => load.componentId === "driver");
  assert.ok(stepperLoad && stepperLoad.supplyPin === "COM" && stepperLoad.returnPin === "GND");
  assert.ok(Math.abs(stepperLoad.currentA - 0.36) < 1e-9);
});
