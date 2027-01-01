import assert from "node:assert/strict";
import test from "node:test";

import { createDefaultBlinkProject } from "../circuit/default-project.ts";
import {
  exportCircuitProject,
  importCircuitProject,
  importStoredCircuitProject,
} from "../circuit/import.ts";
import { removeComponentFromProject } from "../circuit/project.ts";
import { parseCircuitProject, safeParseCircuitProject } from "../circuit/schema.ts";
import type { CircuitProject } from "../circuit/types.ts";
import { ARM_4DOF_GRIPPER, PAN_TILT_2DOF, cloneRobotFixture } from "./fixtures.ts";
import type { RoboticsProject } from "./schema.ts";

function circuitWithRobot(): CircuitProject {
  const base = createDefaultBlinkProject();
  return {
    ...base,
    id: "project-with-robot",
    name: "Pan tilt mount",
    robotics: cloneRobotFixture(PAN_TILT_2DOF),
  };
}

test("a circuit project with robotics validates and round-trips through export/import", () => {
  const project = circuitWithRobot();
  const parsed = parseCircuitProject(project);
  assert.deepEqual(parsed.robotics, PAN_TILT_2DOF);

  const exported = exportCircuitProject(project);
  assert.match(exported, /"robotics"/);
  const imported = importCircuitProject(exported);
  assert.equal(imported.ok, true);
  if (!imported.ok) return;
  assert.equal(imported.migratedFrom, null);
  assert.deepEqual(imported.project.robotics, PAN_TILT_2DOF);

  const parsedAgain = safeParseCircuitProject(JSON.parse(exported));
  assert.equal(parsedAgain.success, true);
  if (parsedAgain.success) assert.deepEqual(parsedAgain.data.robotics, PAN_TILT_2DOF);
});

test("projects without robotics remain valid and contain no robotics key", () => {
  const project = createDefaultBlinkProject();
  const result = safeParseCircuitProject(project);
  assert.equal(result.success, true);
  if (result.success) assert.equal("robotics" in result.data, false);
  const exported = JSON.parse(exportCircuitProject(project)) as Record<string, unknown>;
  assert.equal("robotics" in exported, false);
});

test("stored-project import preserves robotics while overriding identity", () => {
  const project = circuitWithRobot();
  project.robotics = cloneRobotFixture(ARM_4DOF_GRIPPER);
  const imported = importStoredCircuitProject(project, { id: "stored-id", name: "Renamed project" });
  assert.equal(imported.ok, true);
  if (!imported.ok) return;
  assert.equal(imported.project.id, "stored-id");
  assert.equal(imported.project.name, "Renamed project");
  assert.deepEqual(imported.project.robotics, ARM_4DOF_GRIPPER);
});

test("invalid robotics inside a circuit reports issues under $.robotics", () => {
  const project = circuitWithRobot() as CircuitProject;
  const broken = cloneRobotFixture(PAN_TILT_2DOF) as RoboticsProject;
  (broken.joints[0] as Extract<(typeof broken.joints)[number], { type: "revolute" }>).limits = { minDeg: 90, maxDeg: -90 };
  project.robotics = broken;

  const result = safeParseCircuitProject(project);
  assert.equal(result.success, false);
  if (result.success) return;
  assert.ok(result.issues.length > 0);
  for (const issue of result.issues) {
    assert.ok(issue.path.startsWith("$.robotics"), `expected $.robotics path, got ${issue.path}`);
  }
  assert.ok(result.issues.some((issue) => issue.path === "$.robotics.joints[0].limits"));

  const imported = importCircuitProject(project);
  assert.equal(imported.ok, false);
  if (!imported.ok) {
    assert.equal(imported.stage, "schema");
    assert.ok(imported.issues.some((issue) => issue.path.startsWith("$.robotics")));
  }
});

test("invalid robotics fields survive JSON import as schema issues with full paths", () => {
  const project = circuitWithRobot();
  const raw = JSON.parse(exportCircuitProject(project)) as Record<string, unknown>;
  (raw.robotics as Record<string, unknown>).links = [];
  const imported = importCircuitProject(JSON.stringify(raw));
  assert.equal(imported.ok, false);
  if (!imported.ok) {
    assert.equal(imported.stage, "schema");
    assert.ok(imported.issues.some((issue) => issue.path === "$.robotics.links"));
  }
});

test("legacy v0 migration is unaffected and keeps explicitly present robotics", () => {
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

  const legacyWithRobot = { ...legacy, robotics: cloneRobotFixture(PAN_TILT_2DOF) };
  const importedWithRobot = importCircuitProject(legacyWithRobot);
  assert.equal(importedWithRobot.ok, true);
  if (importedWithRobot.ok) {
    assert.equal(importedWithRobot.migratedFrom, 0);
    assert.deepEqual(importedWithRobot.project.robotics, PAN_TILT_2DOF);
  }
});

test("legacy single-robot projects migrate to one-robot scenes and multi-robot scenes round-trip", () => {
  const project = circuitWithRobot();
  const parsed = parseCircuitProject(project);
  assert.ok(parsed.roboticsScene);
  assert.equal(parsed.roboticsScene.robots.length, 1);
  assert.equal(parsed.roboticsScene.robots[0]!.id, "robot1");
  assert.deepEqual(parsed.roboticsScene.robots[0]!.robot, PAN_TILT_2DOF);
  assert.deepEqual(parsed.roboticsScene.robots[0]!.position, [0, 0, 0]);
  assert.deepEqual(parsed.robotics, PAN_TILT_2DOF, "legacy robotics stays readable");

  const sceneProject: CircuitProject = {
    ...createDefaultBlinkProject(),
    id: "scene-project",
    name: "Workcell",
    roboticsScene: {
      schemaVersion: 1,
      name: "Two-Robot Workcell",
      robots: [
        { id: "left", robot: cloneRobotFixture(PAN_TILT_2DOF), position: [-0.25, 0, 0] },
        { id: "right", robot: cloneRobotFixture(ARM_4DOF_GRIPPER), position: [0.25, 0, 0], rotationDeg: [0, 0, 180] },
      ],
      props: [{ id: "block", shape: "box", size: [0.04, 0.04, 0.04], position: [0, 0, 0.02], massKg: 0.05 }],
    },
  };
  const sceneParsed = safeParseCircuitProject(sceneProject);
  assert.equal(sceneParsed.success, true, sceneParsed.success ? "" : JSON.stringify(sceneParsed.issues));
  const exported = exportCircuitProject(sceneProject);
  const imported = importCircuitProject(exported);
  assert.equal(imported.ok, true, imported.ok ? "" : JSON.stringify(imported.issues));
  if (imported.ok) {
    assert.equal(imported.project.roboticsScene?.robots.length, 2);
    assert.deepEqual(imported.project.roboticsScene?.robots[1]!.position, [0.25, 0, 0]);
    assert.equal(imported.project.roboticsScene?.props?.[0]?.id, "block");
  }

  const broken: CircuitProject = {
    ...sceneProject,
    roboticsScene: { ...sceneProject.roboticsScene!, robots: [] },
  };
  const brokenParsed = safeParseCircuitProject(broken);
  assert.equal(brokenParsed.success, false);
  if (!brokenParsed.success) {
    assert.ok(brokenParsed.issues.some((issue) => issue.path.startsWith("$.roboticsScene")), JSON.stringify(brokenParsed.issues));
  }
});

test("removing a circuit component keeps the robotics model attached for binding checks", () => {
  const project = circuitWithRobot();
  const componentId = project.components[0].id;
  const next = removeComponentFromProject(project, componentId);
  assert.equal(next.components.some((component) => component.id === componentId), false);
  assert.deepEqual(next.robotics, PAN_TILT_2DOF);
});
