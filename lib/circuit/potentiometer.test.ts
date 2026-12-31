import assert from "node:assert/strict";
import test from "node:test";

import {
  POT_DEFAULT,
  POT_SWEEP_DEG,
  applyPotOverrides,
  clampPotValue,
  effectivePotValue,
  potAngleDeg,
  potAngleDeltaDeg,
  potKeyAbsolute,
  potKeyDelta,
  potPointerAngleDeg,
  potValueFromAngleDrag,
  potValueFromLinearDrag,
  potWheelDelta,
  setPotValue,
} from "./potentiometer.ts";
import type { CircuitProject } from "./types.ts";

test("clampPotValue bounds and rounds values and falls back for invalid input", () => {
  assert.equal(clampPotValue(0), 0);
  assert.equal(clampPotValue(50), 50);
  assert.equal(clampPotValue(50.4), 50);
  assert.equal(clampPotValue(50.6), 51);
  assert.equal(clampPotValue(-20), 0);
  assert.equal(clampPotValue(140), 100);
  assert.equal(clampPotValue("75"), 75);
  assert.equal(clampPotValue(""), POT_DEFAULT);
  assert.equal(clampPotValue("not a number"), POT_DEFAULT);
  assert.equal(clampPotValue(Number.NaN, 25), 25);
  assert.equal(clampPotValue(Number.POSITIVE_INFINITY, 1000), 100);
  assert.equal(setPotValue(40, 120), 100);
  assert.equal(setPotValue(40, Number.NaN), 40);
});

test("angle helpers match the 270-degree dial sweep and wrap deltas", () => {
  assert.equal(potAngleDeg(0), 0);
  assert.equal(potAngleDeg(50), POT_SWEEP_DEG / 2);
  assert.equal(potAngleDeg(100), POT_SWEEP_DEG);
  assert.equal(Math.round(potPointerAngleDeg(10, 0, 0, 0)), 0);
  assert.equal(Math.round(potPointerAngleDeg(0, 10, 0, 0)), 90);
  assert.equal(Math.round(potPointerAngleDeg(-10, 0, 0, 0)), 180);
  assert.equal(potAngleDeltaDeg(350, 10), 20);
  assert.equal(potAngleDeltaDeg(10, 350), -20);
  assert.equal(potAngleDeltaDeg(0, 200), -160);
});

test("angle and linear drag helpers convert pointer motion to clamped pot values", () => {
  assert.equal(potValueFromAngleDrag(50, 0), 50);
  assert.equal(potValueFromAngleDrag(50, 135), 100); // 135° = half the 270° sweep
  assert.equal(potValueFromAngleDrag(50, -135), 0);
  assert.equal(potValueFromAngleDrag(20, 27), 30);
  assert.equal(potValueFromAngleDrag(95, 54), 100);
  assert.equal(potValueFromAngleDrag(50, Number.NaN), 50);
  assert.equal(potValueFromLinearDrag(50, 70), 100);
  assert.equal(potValueFromLinearDrag(50, -70), 0);
  assert.equal(potValueFromLinearDrag(25, 14, 140), 35);
  assert.equal(potValueFromLinearDrag(25, 14, 0), 25);
});

test("wheel and keyboard helpers produce deterministic adjustments", () => {
  assert.equal(potWheelDelta(-100), 2);
  assert.equal(potWheelDelta(100), -2);
  assert.equal(potWheelDelta(-100, true), 10);
  assert.equal(potWheelDelta(0), 0);
  assert.equal(potKeyDelta("ArrowRight"), 1);
  assert.equal(potKeyDelta("ArrowDown"), -1);
  assert.equal(potKeyDelta("ArrowUp", true), 10);
  assert.equal(potKeyDelta("PageUp"), 10);
  assert.equal(potKeyDelta("PageDown"), -10);
  assert.equal(potKeyDelta("Enter"), null);
  assert.equal(potKeyAbsolute("Home"), 0);
  assert.equal(potKeyAbsolute("End"), 100);
  assert.equal(potKeyAbsolute("Escape"), null);
});

test("effective values and live project overrides keep the source project immutable", () => {
  const project: CircuitProject = {
    schemaVersion: 1,
    id: "pot-overrides",
    name: "Pot overrides",
    description: "",
    board: "arduino-uno",
    code: "",
    connections: [],
    components: [
      { id: "pot_a", type: "potentiometer", label: "Pot A", x: 0, y: 0, properties: { value: 30, resistance: 10000 } },
      { id: "pot_b", type: "potentiometer", label: "Pot B", x: 0, y: 0, properties: { value: 80 } },
      { id: "led", type: "led", label: "LED", x: 0, y: 0, properties: { value: 10 } },
    ],
  };

  assert.equal(effectivePotValue(project.components[0]), 30);
  assert.equal(effectivePotValue(project.components[0], { pot_a: 64.4 }), 64);
  assert.equal(effectivePotValue(project.components[0], { pot_a: 250 }), 100);
  assert.equal(effectivePotValue(project.components[0], { other: 5 }), 30);

  assert.equal(applyPotOverrides(project, undefined), project);
  assert.equal(applyPotOverrides(project, {}), project);
  assert.equal(applyPotOverrides(project, { pot_a: 30 }), project);
  assert.equal(applyPotOverrides(project, { led: 95 }), project, "non-potentiometers are ignored");

  const overridden = applyPotOverrides(project, { pot_a: 75, led: 95 });
  assert.notEqual(overridden, project);
  assert.notEqual(overridden.components, project.components);
  assert.equal(overridden.components[0].properties?.value, 75);
  assert.equal(overridden.components[0].properties?.resistance, 10000);
  assert.equal(overridden.components[1], project.components[1], "untouched components keep identity");
  assert.equal(overridden.components[2], project.components[2], "non-potentiometers are untouched");
  assert.equal(project.components[0].properties?.value, 30, "source component must not be mutated");
});
