import assert from "node:assert/strict";
import test from "node:test";

import { createRoboticsArmDemoProject } from "./demo-project.ts";
import { ARM_3DOF, cloneRobotFixture } from "./fixtures.ts";
import { commitAddSensor, commitRemoveSensor } from "./inspector.ts";
import { safeParseRoboticsProject, type RoboticsProject } from "./schema.ts";
import {
  applyRobotSensorFeedback,
  normalizeSensorAngleDeg,
  resolveRobotSensorReadings,
} from "./sensors.ts";

function withSensorProject() {
  const project = createRoboticsArmDemoProject();
  project.components.push({
    id: "elbow_sensor",
    type: "as5600-magnetic-encoder",
    label: "Elbow angle sensor",
    x: 400,
    y: 320,
    properties: { angleDeg: 90 },
  });
  return project;
}

test("sensor angle normalization wraps negative and full-turn angles into [0, 360)", () => {
  assert.equal(normalizeSensorAngleDeg(-30), 330);
  assert.equal(normalizeSensorAngleDeg(360), 0);
  assert.equal(normalizeSensorAngleDeg(725), 5);
  assert.equal(normalizeSensorAngleDeg(-0), 0);
  assert.equal(normalizeSensorAngleDeg(Number.NaN), 0);
  assert.equal(normalizeSensorAngleDeg(Number.POSITIVE_INFINITY), 0);
  assert.equal(normalizeSensorAngleDeg(75.1234567), 75.123457);
});

test("bound sensor readings mirror physical joint angles and live project overrides", () => {
  const project = withSensorProject();
  const robot = cloneRobotFixture(ARM_3DOF);
  robot.sensors = [{ componentId: "elbow_sensor", jointId: "elbow" }];

  const readings = resolveRobotSensorReadings(robot, project, { elbow: -30 });
  assert.deepEqual(readings, [{
    componentId: "elbow_sensor",
    jointId: "elbow",
    jointName: "Elbow",
    angleDeg: 330,
    jointAngleDeg: -30,
    present: true,
  }]);

  const live = applyRobotSensorFeedback(project, robot, { elbow: -30 });
  assert.notEqual(live, project, "a changed sensor value returns a project copy");
  const sensor = live.components.find((component) => component.id === "elbow_sensor")!;
  assert.equal(sensor.properties?.angleDeg, 330);
  assert.equal(project.components.find((component) => component.id === "elbow_sensor")!.properties?.angleDeg, 90, "input project is not mutated");
  assert.equal(live.components.find((component) => component.id === "servo_elbow"), project.components.find((component) => component.id === "servo_elbow"));
  assert.equal(applyRobotSensorFeedback(live, robot, { elbow: -30 }), live, "unchanged values keep identity");

  // Missing joint telemetry falls back to the home angle.
  const home = resolveRobotSensorReadings(robot, project, {});
  assert.equal(home[0].angleDeg, (robot.joints.find((joint) => joint.id === "elbow") as Extract<(typeof robot.joints)[number], { type: "revolute" }>).homeDeg);

  // Missing or wrong-type sensor components do not create an override.
  const withoutSensor = createRoboticsArmDemoProject();
  const missing = resolveRobotSensorReadings(robot, withoutSensor, { elbow: 40 });
  assert.equal(missing[0].present, false);
  assert.equal(applyRobotSensorFeedback(withoutSensor, robot, { elbow: 40 }), withoutSensor);
  const wrongType = { ...project, components: project.components.map((component) => component.id === "elbow_sensor" ? { ...component, type: "potentiometer" } : component) };
  assert.equal(applyRobotSensorFeedback(wrongType, robot, { elbow: 40 }), wrongType);

  const noBindings = cloneRobotFixture(ARM_3DOF);
  delete noBindings.sensors;
  assert.deepEqual(resolveRobotSensorReadings(noBindings, project, { elbow: 40 }), []);
  assert.equal(applyRobotSensorFeedback(project, noBindings, { elbow: 40 }), project);
});

test("schema validates optional sensor bindings and rejects bad references", () => {
  const robot = cloneRobotFixture(ARM_3DOF);
  robot.sensors = [{ componentId: "elbow_sensor", jointId: "elbow" }];
  const valid = safeParseRoboticsProject(robot);
  assert.equal(valid.success, true);
  if (valid.success) assert.deepEqual(valid.data.sensors, robot.sensors);

  const invalid = (mutate: (candidate: Record<string, unknown>) => void, expectedPath: RegExp, message: RegExp) => {
    const candidate = structuredClone(robot) as unknown as Record<string, unknown>;
    mutate(candidate);
    const result = safeParseRoboticsProject(candidate);
    assert.equal(result.success, false);
    if (!result.success) {
      const issue = result.issues.find((item) => expectedPath.test(item.path));
      assert.ok(issue, `expected issue at ${expectedPath}: ${JSON.stringify(result.issues)}`);
      assert.match(issue.message, message);
    }
  };

  invalid((candidate) => { candidate.sensors = "nope"; }, /\$\.sensors$/, /array of sensor bindings/);
  invalid((candidate) => { candidate.sensors = [null]; }, /\$\.sensors\[0\]$/, /sensor binding object/);
  invalid((candidate) => { candidate.sensors = [{ componentId: "elbow_sensor", jointId: "missing" }]; }, /\$\.sensors\[0\]\.jointId$/, /Unknown joint/);
  invalid((candidate) => { candidate.sensors = [{ componentId: "bad id!", jointId: "elbow" }]; }, /\$\.sensors\[0\]\.componentId$/, /letters, digits/);
  invalid((candidate) => { candidate.sensors = [{ componentId: "elbow_sensor", jointId: "elbow", extra: true }]; }, /\$\.sensors\[0\]\.extra$/, /Unknown field/);
  invalid((candidate) => {
    candidate.sensors = [
      { componentId: "sensor_a", jointId: "elbow" },
      { componentId: "sensor_b", jointId: "elbow" },
    ];
  }, /\$\.sensors\[1\]\.jointId$/, /already has a sensor binding/);
  invalid((candidate) => {
    candidate.sensors = [
      { componentId: "sensor_a", jointId: "elbow" },
      { componentId: "sensor_a", jointId: "waist" },
    ];
  }, /\$\.sensors\[1\]\.componentId$/, /already bound/);
});

test("inspector helpers add and remove feedback sensors as validated immutable commits", () => {
  const robot = cloneRobotFixture(ARM_3DOF);
  delete robot.sensors;
  const added = commitAddSensor(robot, "elbow", "elbow_sensor");
  assert.equal(added.ok, true);
  if (!added.ok) return;
  assert.equal(added.changed, true);
  assert.deepEqual(added.robot.sensors, [{ componentId: "elbow_sensor", jointId: "elbow" }]);
  assert.equal(robot.sensors, undefined, "input robot is untouched");

  const same = commitAddSensor(added.robot, "elbow", "elbow_sensor");
  assert.equal(same.ok, true);
  if (same.ok) assert.equal(same.changed, false);

  const jointTaken = commitAddSensor(added.robot, "elbow", "other_sensor");
  assert.equal(jointTaken.ok, false);
  if (!jointTaken.ok) assert.match(jointTaken.error, /already uses sensor/);

  const sensorTaken = commitAddSensor(added.robot, "waist", "elbow_sensor");
  assert.equal(sensorTaken.ok, false);
  if (!sensorTaken.ok) assert.match(sensorTaken.error, /already bound/);

  const invalid = commitAddSensor(added.robot, "missing", "sensor_b");
  assert.equal(invalid.ok, false);
  const badId = commitAddSensor(added.robot, "waist", "bad id!");
  assert.equal(badId.ok, false);

  const removed = commitRemoveSensor(added.robot, "elbow");
  assert.equal(removed.ok, true);
  if (removed.ok) {
    assert.equal(removed.changed, true);
    assert.equal(removed.robot.sensors, undefined);
    assert.equal(added.robot.sensors?.length, 1, "prior robot keeps its binding");
  }
  const missing = commitRemoveSensor(robot, "elbow");
  assert.equal(missing.ok, true);
  if (missing.ok) assert.equal(missing.changed, false);

  const parsed = safeParseRoboticsProject(added.robot as RoboticsProject);
  assert.equal(parsed.success, true);
});
