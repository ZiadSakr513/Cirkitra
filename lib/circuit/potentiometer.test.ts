import assert from "node:assert/strict";
import test from "node:test";

import {
  clampPotValue,
  dragPotValue,
  POT_DEFAULT,
  POT_FINE_DRAG_PERCENT_PER_PX,
  potAngleForValue,
  potentiometersFromProject,
  potValueFromComponent,
  stepPotValue,
  withPotOverrides,
  withPotValue,
} from "./potentiometer.ts";
import { createDefaultBlinkProject } from "./default-project.ts";
import type { CircuitProject } from "./types.ts";

function projectWithPot(): CircuitProject {
  const base = createDefaultBlinkProject();
  return {
    ...base,
    components: [
      ...base.components,
      { id: "pot1", type: "potentiometer", label: "Control Pot", x: 40, y: 40, properties: { value: 50, resistance: 10000 } },
    ],
  };
}

test("clampPotValue clamps, rounds, and falls back to 50 for invalid values", () => {
  assert.equal(clampPotValue(-20), 0);
  assert.equal(clampPotValue(140), 100);
  assert.equal(clampPotValue(25.4), 25);
  assert.equal(clampPotValue(25.6), 26);
  assert.equal(clampPotValue(Number.NaN), POT_DEFAULT);
  assert.equal(clampPotValue(Number.POSITIVE_INFINITY), POT_DEFAULT);
  assert.equal(clampPotValue("60"), POT_DEFAULT);
  assert.equal(clampPotValue(undefined), POT_DEFAULT);
});

test("potValueFromComponent reads only potentiometer properties", () => {
  assert.equal(potValueFromComponent({ type: "potentiometer", properties: { value: 73 } }), 73);
  assert.equal(potValueFromComponent({ type: "potentiometer", properties: { value: 180 } }), 100);
  assert.equal(potValueFromComponent({ type: "potentiometer" }), POT_DEFAULT);
  assert.equal(potValueFromComponent({ type: "servo", properties: { value: 10 } }), POT_DEFAULT);
  assert.equal(potValueFromComponent(undefined), POT_DEFAULT);
});

test("stepPotValue handles single, fine, page steps and clamps bounds", () => {
  assert.equal(stepPotValue(50, 1), 51);
  assert.equal(stepPotValue(50, -5), 45);
  assert.equal(stepPotValue(2, -10), 0);
  assert.equal(stepPotValue(98, 10), 100);
  assert.equal(stepPotValue(50, Number.NaN), 50);
});

test("dragPotValue maps vertical drag to percent, supports Shift fine mode, and clamps", () => {
  // Dragging up 100px at 0.5%/px increases by 50%.
  assert.equal(dragPotValue(50, 200, 100), 100);
  // Dragging down 100px decreases by 50%.
  assert.equal(dragPotValue(50, 200, 300), 0);
  // Small precise drags round to the nearest percent.
  assert.equal(dragPotValue(50, 200, 190), 55);
  assert.equal(dragPotValue(50, 200, 199), 51);
  // Fine mode moves 5x less for the same distance.
  assert.equal(dragPotValue(50, 200, 100, true), Math.round(50 + 100 * POT_FINE_DRAG_PERCENT_PER_PX));
  // Never escapes 0..100.
  assert.equal(dragPotValue(95, 200, 0), 100);
  assert.equal(dragPotValue(5, 200, 500), 0);
});

test("potAngleForValue sweeps -135°..+135° with 0° at the center", () => {
  assert.equal(potAngleForValue(0), -135);
  assert.equal(potAngleForValue(50), 0);
  assert.equal(potAngleForValue(100), 135);
  assert.equal(potAngleForValue(25), -67.5);
});

test("potentiometersFromProject lists potentiometers with labels and default value", () => {
  const project = projectWithPot();
  project.components.push({ id: "pot2", type: "potentiometer", label: "  ", x: 0, y: 0 });
  const pots = potentiometersFromProject(project);
  assert.deepEqual(pots, [
    { id: "pot1", label: "Control Pot", value: 50 },
    { id: "pot2", label: "Potentiometer", value: 50 },
  ]);
  assert.deepEqual(potentiometersFromProject(createDefaultBlinkProject()), []);
});

test("withPotValue updates only the target potentiometer and preserves other references", () => {
  const robotics = { schemaVersion: 1, name: "Robot", links: [], joints: [] } as unknown as NonNullable<CircuitProject["robotics"]>;
  const project: CircuitProject = { ...projectWithPot(), robotics };
  const originalPot = project.components.find((component) => component.id === "pot1")!;
  const updated = withPotValue(project, "pot1", 87.6);
  const updatedPot = updated.components.find((component) => component.id === "pot1")!;
  assert.equal(updatedPot.properties?.value, 88);
  assert.equal(updatedPot.properties?.resistance, 10000, "other properties survive");
  assert.equal(updatedPot.label, originalPot.label);
  assert.equal(updatedPot.x, originalPot.x);
  assert.equal(updated.components.length, project.components.length);
  assert.notEqual(updated, project);
  assert.notEqual(updated.components, project.components);
  assert.equal(updated.robotics, robotics, "robotics model reference is preserved for the 3D viewport");
  assert.equal(updated.code, project.code);
  assert.equal(updated.connections, project.connections, "connections array reference is untouched");
  // Clamps out-of-range values.
  assert.equal(withPotValue(project, "pot1", 400).components.find((component) => component.id === "pot1")!.properties?.value, 100);
  // No-op cases return the same project object.
  assert.equal(withPotValue(project, "pot1", 50), project, "unchanged value is a no-op");
  assert.equal(withPotValue(project, "unknown", 30), project);
  assert.equal(withPotValue(project, "led1", 30), project, "non-potentiometer components are ignored");
});

test("withPotOverrides applies live values for multiple pots and shares untouched references", () => {
  const base = projectWithPot();
  const second: CircuitProject = {
    ...base,
    components: [
      ...base.components,
      { id: "pot2", type: "potentiometer", label: "Second pot", x: 0, y: 0, properties: { value: 20 } },
    ],
  };
  assert.equal(withPotOverrides(base, new Map()), base, "empty overrides return the same project");
  const patched = withPotOverrides(second, new Map([["pot1", 75], ["pot2", 10]]));
  assert.equal(patched.components.find((component) => component.id === "pot1")!.properties?.value, 75);
  assert.equal(patched.components.find((component) => component.id === "pot2")!.properties?.value, 10);
  assert.equal(patched.components.find((component) => component.id === "led1"), second.components.find((component) => component.id === "led1"), "unrelated components keep their identity");
  assert.equal(patched.connections, second.connections);
  assert.equal(patched.code, second.code);
});
