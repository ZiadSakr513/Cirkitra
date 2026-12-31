import assert from "node:assert/strict";
import test from "node:test";

import type { CircuitProject } from "../circuit/types.ts";
import { ArduinoSimulator } from "./engine.ts";
import { MultiBoardSimulator } from "./multi-board.ts";

const liveCode = `#include <Servo.h>
Servo arm;
void setup() {
  arm.attach(9);
}
void loop() {
  int reading = analogRead(A0);
  arm.write(map(reading, 0, 1023, 0, 180));
  delay(20);
}`;

function createLiveProject(): CircuitProject {
  return {
    schemaVersion: 1,
    id: "live-pot",
    name: "Live pot",
    description: "",
    board: "arduino-uno",
    code: liveCode,
    components: [
      { id: "uno", type: "arduino-uno", label: "Arduino Uno", x: 0, y: 0, properties: { clockHz: 16_000_000 } },
      { id: "pot", type: "potentiometer", label: "Pot", x: 0, y: 0, properties: { value: 25, resistance: 10_000 } },
    ],
    connections: [
      { id: "pot-vcc", from: { componentId: "pot", pin: "VCC" }, to: { componentId: "uno", pin: "5V" } },
      { id: "pot-gnd", from: { componentId: "pot", pin: "GND" }, to: { componentId: "uno", pin: "GND" } },
      { id: "pot-sig", from: { componentId: "pot", pin: "SIG" }, to: { componentId: "uno", pin: "A0" } },
    ],
  };
}

function withPotValue(project: CircuitProject, value: number): CircuitProject {
  return {
    ...project,
    components: project.components.map((component) =>
      component.id === "pot"
        ? { ...component, properties: { ...component.properties, value } }
        : component),
  };
}

test("MultiBoardSimulator live project updates affect a running sketch without resetting time or publishing per update", () => {
  const project = createLiveProject();
  const simulator = new MultiBoardSimulator(project.code);
  simulator.attachProject(project);
  simulator.run();
  simulator.advance(0);
  simulator.advance(100);
  const initial = simulator.getSnapshot();
  assert.equal(initial.status, "running");
  assert.equal(initial.servos[0]?.angle, 45, "25% pot maps to 45°");
  const timeBefore = initial.timeMs;

  let notifications = 0;
  simulator.subscribe(() => { notifications += 1; });
  simulator.updateProjectLive(withPotValue(project, 75));
  assert.equal(notifications, 0, "live drag updates must stay silent until the next simulator tick");
  assert.equal(simulator.getSnapshot().timeMs, timeBefore, "snapshot time does not reset on live update");

  simulator.advance(100);
  const updated = simulator.getSnapshot();
  assert.equal(updated.status, "running");
  assert.ok(updated.timeMs > timeBefore + 80, `time should continue, got ${updated.timeMs} after ${timeBefore}`);
  assert.equal(updated.servos[0]?.angle, 135, "75% pot maps to 135° in the running sketch");
  assert.ok(notifications > 0, "the regular advance still publishes one snapshot per tick");
});

test("ArduinoSimulator live updates are silent and topology changes fall back to attachProject", () => {
  const project = createLiveProject();
  const simulator = new ArduinoSimulator(project.code);
  simulator.attachProject(project);
  simulator.run();
  simulator.advance(0);
  simulator.advance(100);
  assert.equal(simulator.getSnapshot().servos[0]?.angle, 45);
  const timeBefore = simulator.getSnapshot().timeMs;

  let notifications = 0;
  const unsubscribe = simulator.subscribe(() => { notifications += 1; });
  const updatedProject = withPotValue(project, 75);
  simulator.updateProjectLive(updatedProject);
  assert.equal(notifications, 0);
  simulator.advance(100);
  assert.equal(simulator.getSnapshot().servos[0]?.angle, 135);
  assert.ok(simulator.getSnapshot().timeMs > timeBefore + 80);

  const disconnected: CircuitProject = {
    ...updatedProject,
    connections: updatedProject.connections.filter((wire) => wire.id !== "pot-sig"),
  };
  simulator.updateProjectLive(disconnected);
  const afterTopologyChange = simulator.getSnapshot();
  assert.equal(afterTopologyChange.timeMs, 0, "topology edits reset like attachProject");
  assert.equal(afterTopologyChange.status, "idle");
  unsubscribe();
});
