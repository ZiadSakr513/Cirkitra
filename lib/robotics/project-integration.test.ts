import assert from "node:assert/strict";
import test from "node:test";

import { exportCircuitProject, importCircuitProject, importStoredCircuitProject } from "../circuit/import.ts";
import { removeComponentFromProject } from "../circuit/project.ts";
import { parseCircuitProject, safeParseCircuitProject } from "../circuit/schema.ts";
import type { CircuitProject } from "../circuit/types.ts";
import { cloneRobotFixture, PAN_TILT_2DOF } from "./fixtures.ts";
import type { RoboticsProject } from "./schema.ts";

function circuitWithRobot(): CircuitProject {
  return {
    schemaVersion: 1,
    id: "project-1",
    name: "Pan tilt mount",
    description: "Test project",
    board: "arduino-uno",
    components: [
      { id: "uno", type: "arduino-uno", label: "Arduino Uno", x: 0, y: 0 },
      { id: "servo1", type: "servo", label: "Pan servo", x: 300, y: 0, properties: { angle: 90 } },
    ],
    connections: [],
    code: "void setup() {} void loop() {}",
    robotics: cloneRobotFixture(PAN_TILT_2DOF),
  };
}

test("a circuit project with a robotics model validates and round-trips through export/import", () => {
  const project = circuitWithRobot();
  const parsed = parseCircuitProject(project);
  assert.deepEqual(parsed.robotics, PAN_TILT_2DOF);

  const exported = exportCircuitProject(project);
  assert.match(exported, /"robotics"/);
  const imported = importCircuitProject(exported);
  assert.equal(imported.ok, true);
  if (imported.ok) {
    assert.deepEqual(imported.project.robotics, PAN_TILT_2DOF);
    assert.equal(imported.migratedFrom, null);
  }
});

test("projects without robotics remain valid and contain no robotics key", () => {
  const project = circuitWithRobot();
  delete project.robotics;
  const result = safeParseCircuitProject(project);
  assert.equal(result.success, true);
  if (result.success) {
    assert.equal("robotics" in result.data, false);
  }
});

test("stored-project import preserves robotics while overriding identity", () => {
  const imported = importStoredCircuitProject(circuitWithRobot(), { id: "stored-id", name: "Renamed project" });
  assert.equal(imported.ok, true);
  if (imported.ok) {
    assert.equal(imported.project.id, "stored-id");
    assert.equal(imported.project.name, "Renamed project");
    assert.deepEqual(imported.project.robotics, PAN_TILT_2DOF);
  }
});

test("invalid robotics inside a project reports issues under $.robotics", () => {
  const project = circuitWithRobot() as CircuitProject;
  const broken = cloneRobotFixture(PAN_TILT_2DOF) as RoboticsProject;
  broken.joints[0].limits = { minDeg: 90, maxDeg: -90 };
  project.robotics = broken;
  const result = safeParseCircuitProject(project);
  assert.equal(result.success, false);
  if (!result.success) {
    assert.ok(result.issues.length > 0);
    for (const issue of result.issues) {
      assert.ok(issue.path.startsWith("$.robotics"), `expected $.robotics path, got ${issue.path}`);
    }
    assert.ok(result.issues.some((issue) => issue.path === "$.robotics.joints[0].limits"));
  }
});

test("legacy v0 migration is unaffected and can be imported without robotics", () => {
  const legacy = {
    version: 0,
    id: "legacy-1",
    name: "Legacy",
    board: "arduino:avr:uno",
    components: [],
    connections: [],
    code: "void setup() {} void loop() {}",
  };
  const imported = importCircuitProject(legacy);
  assert.equal(imported.ok, true);
  if (imported.ok) {
    assert.equal(imported.migratedFrom, 0);
    assert.equal(imported.project.robotics, undefined);
  }
});

test("removing a component keeps the robotics model attached for runtime binding status", () => {
  const project = circuitWithRobot();
  const next = removeComponentFromProject(project, "servo1");
  assert.equal(next.components.some((component) => component.id === "servo1"), false);
  assert.deepEqual(next.robotics, PAN_TILT_2DOF);
});

test("a robotics model on a migrated project only survives when explicitly present", () => {
  const parsed = parseCircuitProject(circuitWithRobot());
  assert.ok(parsed.robotics);
  const imported = importCircuitProject(circuitWithRobot());
  assert.equal(imported.ok, true);
  if (imported.ok) assert.ok(imported.project.robotics);
});
