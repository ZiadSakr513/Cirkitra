import assert from "node:assert/strict";
import test from "node:test";

import { degreesToRadians } from "./math.ts";
import { ROBOT_SERVO_CONTROLLER_DEFAULTS, servoControlTorque } from "./servo-controller.ts";

function torque(overrides: Partial<Parameters<typeof servoControlTorque>[0]> = {}) {
  return servoControlTorque({
    currentAngleRad: 0,
    angularVelocityRadPerSec: 0,
    targetDeg: 0,
    maxTorqueNm: 2,
    noLoadSpeedDegPerSec: 360,
    ...overrides,
  });
}

test("disabled, zero-torque, and non-finite inputs produce zero torque", () => {
  assert.equal(torque({ enabled: false, targetDeg: 90 }), 0);
  assert.equal(torque({ maxTorqueNm: 0, targetDeg: 90 }), 0);
  assert.equal(torque({ currentAngleRad: Number.NaN, targetDeg: 90 }), 0);
  assert.equal(torque({ targetDeg: Number.POSITIVE_INFINITY }), 0);
  assert.equal(torque({ angularVelocityRadPerSec: Number.NaN, targetDeg: 90 }), 0);
  assert.equal(torque({ targetDeg: 0 }), 0);
});

test("proportional torque points toward the target and clamps to stall torque", () => {
  const positive = torque({ targetDeg: 30, maxTorqueNm: 100 });
  assert.ok(positive > 0);
  assert.ok(Math.abs(positive - ROBOT_SERVO_CONTROLLER_DEFAULTS.kp * degreesToRadians(30)) < 1e-9);

  const negative = torque({ targetDeg: -30, maxTorqueNm: 100 });
  assert.ok(negative < 0);

  assert.equal(torque({ targetDeg: 90, maxTorqueNm: 0.2 }), 0.2);
  assert.equal(torque({ targetDeg: -90, maxTorqueNm: 0.2 }), -0.2);
  assert.equal(torque({ targetDeg: 30, maxTorqueNm: 5 }), 5);
});

test("damping resists motion and extra speed damping engages above no-load speed", () => {
  const speedLimit = degreesToRadians(360);
  const below = torque({
    targetDeg: 90,
    maxTorqueNm: 5,
    angularVelocityRadPerSec: speedLimit * 0.5,
  });
  const above = torque({
    targetDeg: 90,
    maxTorqueNm: 5,
    angularVelocityRadPerSec: speedLimit * 1.6,
  });
  const brakingAbove = torque({
    targetDeg: -90,
    maxTorqueNm: 5,
    angularVelocityRadPerSec: -speedLimit * 1.6,
  });

  assert.ok(below > 0, "below the speed limit the servo still drives toward target");
  assert.ok(above < 0, `above the speed limit the servo must brake, got ${above}`);
  assert.ok(above < below);
  assert.ok(brakingAbove > 0, "lowering past the speed limit must produce upward braking torque");

  // Within the speed limit and below saturation, increasing speed reduces
  // driving torque (viscous damping).
  const slow = torque({ targetDeg: 10, maxTorqueNm: 5, angularVelocityRadPerSec: speedLimit * 0.1 });
  const faster = torque({ targetDeg: 10, maxTorqueNm: 5, angularVelocityRadPerSec: speedLimit * 0.4 });
  assert.ok(slow > 0 && faster > 0);
  assert.ok(faster < slow);
});
