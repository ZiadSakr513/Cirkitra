import assert from "node:assert/strict";
import test from "node:test";

import { VALID_ROBOT_FIXTURES } from "./fixtures.ts";
import { MATERIALS, MATERIAL_IDS } from "./materials.ts";
import {
  PART_DEFAULTS,
  computeLinkPhysical,
  linkAabb,
  partCollisionShapes,
  partMassKg,
  resolveGripperDimensions,
  summarizeRobotPhysical,
} from "./parts.ts";
import { ROBOTICS_SCHEMA_VERSION, type RobotLink, type RoboticsProject } from "./schema.ts";
import { SERVO_MODEL_IDS, SERVO_SPECS, resolveServoSpec } from "./servos.ts";

function approx(actual: number, expected: number, epsilon = 1e-9, label = "") {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${label} expected ${expected}, got ${actual}`);
}

test("material, part-default, and servo preset tables are complete and finite", () => {
  for (const id of MATERIAL_IDS) {
    const material = MATERIALS[id];
    assert.equal(material.id, id);
    assert.ok(material.densityKgM3 > 0 && Number.isFinite(material.densityKgM3));
    assert.ok(material.friction >= 0 && Number.isFinite(material.friction));
  }
  assert.equal(MATERIALS.aluminum.densityKgM3, 2700);
  assert.equal(MATERIALS.steel.densityKgM3, 7850);
  assert.equal(PART_DEFAULTS.fastener.foot.material, "rubber");

  for (const id of SERVO_MODEL_IDS) {
    const spec = SERVO_SPECS[id];
    assert.equal(spec.id, id);
    assert.ok(spec.maxTorqueNm > 0);
    assert.ok(spec.noLoadSpeedDegPerSec > 0);
    assert.ok(spec.stallCurrentA >= spec.holdingCurrentA);
  }
  const overridden = resolveServoSpec("sg90", { maxTorqueNm: 0.4, maxSpeedDegPerSec: 720 });
  assert.equal(overridden.maxTorqueNm, 0.4);
  assert.equal(overridden.noLoadSpeedDegPerSec, 720);
  assert.equal(overridden.baseModel, "sg90");
  assert.equal(overridden.torqueOverridden, true);
  assert.equal(overridden.speedOverridden, true);
  const generic = resolveServoSpec();
  assert.equal(generic.id, "generic");
});

test("collision primitives match part dimensions, defaults, and transforms", () => {
  const plateShapes = partCollisionShapes({
    kind: "plate",
    size: [0.2, 0.1, 0.02],
    origin: [0.1, 0, 0.05],
    rotationDeg: [0, 0, 90],
  });
  assert.equal(plateShapes.length, 1);
  assert.equal(plateShapes[0].type, "box");
  if (plateShapes[0].type === "box") {
    assert.deepEqual(plateShapes[0].size, [0.2, 0.1, 0.02]);
    assert.ok(Math.abs(plateShapes[0].origin[0] - 0.1) < 1e-12);
    assert.ok(Math.abs(plateShapes[0].origin[2] - 0.05) < 1e-12);
    approx(plateShapes[0].quaternion[0], Math.SQRT1_2, 1e-9, "quat w");
    approx(plateShapes[0].quaternion[3], Math.SQRT1_2, 1e-9, "quat z");
  }

  const linkShapes = partCollisionShapes({ kind: "link", length: 0.14 });
  assert.equal(linkShapes.length, 1);
  if (linkShapes[0].type === "box") {
    assert.deepEqual(linkShapes[0].size, [
      PART_DEFAULTS.link.width,
      PART_DEFAULTS.link.thickness,
      0.14,
    ]);
    assert.deepEqual(linkShapes[0].origin, [0, 0, 0.07]);
  }

  const gripper = { kind: "gripper", fingerLength: 0.065, width: 0.06, opening: 0.035 } as const;
  const gripperShapes = partCollisionShapes(gripper);
  assert.equal(gripperShapes.length, 3);
  const dims = resolveGripperDimensions(gripper);
  assert.ok(dims.opening > 0 && dims.opening <= dims.width);
  if (gripperShapes[1].type === "box" && gripperShapes[2].type === "box") {
    approx(gripperShapes[1].origin[1], dims.jawCenterY, 1e-12, "positive jaw y");
    approx(gripperShapes[2].origin[1], -dims.jawCenterY, 1e-12, "negative jaw y");
  }

  const discShape = partCollisionShapes({ kind: "disc", radius: 0.04, thickness: 0.008 })[0];
  assert.equal(discShape.type, "cylinder");
  if (discShape.type === "cylinder") {
    assert.equal(discShape.radius, 0.04);
    assert.equal(discShape.height, 0.008);
  }

  const footShape = partCollisionShapes({ kind: "fastener", style: "foot" })[0];
  assert.equal(footShape.type, "cylinder");
  if (footShape.type === "cylinder") {
    assert.equal(footShape.radius, PART_DEFAULTS.fastener.foot.radius);
    assert.equal(footShape.height, PART_DEFAULTS.fastener.foot.length);
  }
});

test("link AABB accounts for part rotation and anchor offsets", () => {
  const rotatedPlate: RobotLink = {
    id: "base",
    name: "Base",
    parts: [
      {
        kind: "plate",
        size: [0.2, 0.1, 0.02],
        origin: [0.1, 0, 0.05],
        rotationDeg: [0, 0, 90],
      },
    ],
  };
  const bounds = linkAabb(rotatedPlate);
  approx(bounds.min[0], 0.05, 1e-9, "min x");
  approx(bounds.max[0], 0.15, 1e-9, "max x");
  approx(bounds.min[1], -0.1, 1e-9, "min y");
  approx(bounds.max[1], 0.1, 1e-9, "max y");
  approx(bounds.min[2], 0.04, 1e-9, "min z");
  approx(bounds.max[2], 0.06, 1e-9, "max z");

  const linkBounds = linkAabb({
    id: "arm",
    name: "Arm",
    parts: [{ kind: "link", length: 0.2, width: 0.03, thickness: 0.01 }],
  });
  approx(linkBounds.min[2], 0, 1e-12);
  approx(linkBounds.max[2], 0.2, 1e-12);
  approx(linkBounds.min[0], -0.015, 1e-12);
  approx(linkBounds.max[1], 0.005, 1e-12);
});

test("single-box mass and inertia match analytic formulas", () => {
  const link: RobotLink = {
    id: "plate",
    name: "Plate",
    parts: [{ kind: "plate", size: [0.2, 0.1, 0.01], material: "aluminum" }],
  };
  const physical = computeLinkPhysical(link);
  const mass = 2700 * 0.2 * 0.1 * 0.01;
  approx(physical.massKg, mass, 1e-12, "mass");
  approx(partMassKg(link.parts[0]), mass, 1e-12, "part mass");
  approx(physical.centerOfMass[0], 0, 1e-12);
  approx(physical.inertiaKgM2.ixx, (mass * (0.1 * 0.1 + 0.01 * 0.01)) / 12, 1e-12, "ixx");
  approx(physical.inertiaKgM2.iyy, (mass * (0.2 * 0.2 + 0.01 * 0.01)) / 12, 1e-12, "iyy");
  approx(physical.inertiaKgM2.izz, (mass * (0.2 * 0.2 + 0.1 * 0.1)) / 12, 1e-12, "izz");
  approx(physical.inertiaKgM2.ixy, 0, 1e-12);
  approx(physical.friction, MATERIALS.aluminum.friction, 1e-12);
});

test("composite links combine centers of mass and parallel-axis inertia", () => {
  const link: RobotLink = {
    id: "base",
    name: "Base",
    parts: [
      { kind: "plate", size: [0.1, 0.1, 0.02], origin: [0, 0, 0.01], material: "aluminum" },
      { kind: "plate", size: [0.1, 0.1, 0.02], origin: [0.2, 0, 0.01], material: "aluminum" },
    ],
  };
  const physical = computeLinkPhysical(link);
  const each = 2700 * 0.1 * 0.1 * 0.02;
  approx(physical.massKg, each * 2, 1e-12, "mass");
  approx(physical.centerOfMass[0], 0.1, 1e-12, "com x");
  approx(physical.centerOfMass[2], 0.01, 1e-12, "com z");
  const ownIzz = (each * (0.1 * 0.1 + 0.1 * 0.1)) / 12;
  const expectedIzz = 2 * (ownIzz + each * 0.1 * 0.1);
  approx(physical.inertiaKgM2.izz, expectedIzz, 1e-12, "parallel-axis izz");
  assert.ok(physical.inertiaKgM2.ixx > 0 && physical.inertiaKgM2.iyy > 0);
});

test("mass, COM, inertia, and friction overrides apply as documented", () => {
  const baseLink: RobotLink = {
    id: "base",
    name: "Base",
    parts: [{ kind: "plate", size: [0.1, 0.1, 0.02], origin: [0, 0, 0.01], material: "aluminum" }],
  };
  const derived = computeLinkPhysical(baseLink);
  const scaled = computeLinkPhysical({ ...baseLink, massKg: derived.massKg * 3 });
  approx(scaled.massKg, derived.massKg * 3, 1e-12);
  approx(scaled.inertiaKgM2.ixx, derived.inertiaKgM2.ixx * 3, 1e-12);
  approx(scaled.centerOfMass[2], derived.centerOfMass[2], 1e-12);

  const shifted = computeLinkPhysical({ ...baseLink, centerOfMass: [0.05, 0, 0.01] });
  const expectedIzz = derived.inertiaKgM2.izz + derived.massKg * 0.05 * 0.05;
  approx(shifted.centerOfMass[0], 0.05, 1e-12);
  approx(shifted.inertiaKgM2.izz, expectedIzz, 1e-12, "shifted izz");
  // Shifting the reference point along x leaves Ixx unchanged and raises Iyy/Izz.
  approx(shifted.inertiaKgM2.ixx, derived.inertiaKgM2.ixx, 1e-12, "shifted ixx");
  approx(
    shifted.inertiaKgM2.iyy,
    derived.inertiaKgM2.iyy + derived.massKg * 0.05 * 0.05,
    1e-12,
    "shifted iyy",
  );

  const explicit = computeLinkPhysical({
    ...baseLink,
    inertiaDiagonalKgM2: [0.0001, 0.0002, 0.0003],
    friction: 1.1,
  });
  assert.deepEqual(explicit.inertiaKgM2, {
    ixx: 0.0001,
    iyy: 0.0002,
    izz: 0.0003,
    ixy: 0,
    ixz: 0,
    iyz: 0,
  });
  assert.equal(explicit.friction, 1.1);
});

test("fixtures have grounded root bounds, positive physical summaries, and no NaNs", () => {
  for (const fixture of VALID_ROBOT_FIXTURES) {
    const summary = summarizeRobotPhysical(fixture);
    assert.ok(summary.totalMassKg > 0.5 && Number.isFinite(summary.totalMassKg), `${fixture.name} total mass`);
    for (const link of fixture.links) {
      const physical = summary.links[link.id];
      assert.ok(physical, `${fixture.name} missing physical for ${link.id}`);
      assert.ok(physical.massKg > 0 && Number.isFinite(physical.massKg));
      assert.ok(physical.inertiaKgM2.ixx > 0 && physical.inertiaKgM2.iyy > 0 && physical.inertiaKgM2.izz > 0);
      for (const value of [
        ...physical.centerOfMass,
        physical.inertiaKgM2.ixx,
        physical.inertiaKgM2.iyy,
        physical.inertiaKgM2.izz,
        physical.inertiaKgM2.ixy,
        physical.inertiaKgM2.ixz,
        physical.inertiaKgM2.iyz,
      ]) {
        assert.ok(Number.isFinite(value), `${fixture.name}/${link.id} has non-finite physical value`);
      }
    }
    const root = fixture.links.find((link) => link.id === "base")!;
    const bounds = linkAabb(root);
    approx(bounds.min[2], 0, 1e-9, `${fixture.name} root bottom`);
  }
});

test("zero-joint static robot still produces physical properties", () => {
  const staticRobot: RoboticsProject = {
    schemaVersion: ROBOTICS_SCHEMA_VERSION,
    name: "Static fixture",
    links: [{ id: "base", name: "Base", parts: [{ kind: "plate", size: [0.1, 0.1, 0.02], origin: [0, 0, 0.01] }] }],
    joints: [],
  };
  const summary = summarizeRobotPhysical(staticRobot);
  assert.ok(summary.totalMassKg > 0);
  assert.ok(summary.links.base.inertiaKgM2.ixx > 0);
});
