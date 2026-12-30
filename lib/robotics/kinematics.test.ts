import assert from "node:assert/strict";
import test from "node:test";
import { Quaternion, Vector3 } from "three";

import { ARM_3DOF, PAN_TILT_2DOF, VALID_ROBOT_FIXTURES } from "./fixtures.ts";
import { clampJointAngle, clampJointAngles, solveRobotPose, type LinkPose } from "./kinematics.ts";
import type { RoboticsProject, Vec3 } from "./schema.ts";

function approx(actual: number, expected: number, epsilon = 1e-6, label = "") {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${label} expected ${expected}, got ${actual}`);
}

function approxVec(actual: Vec3, expected: Vec3, epsilon = 1e-6, label = "") {
  for (let index = 0; index < 3; index += 1) approx(actual[index], expected[index], epsilon, `${label}[${index}]`);
}

function rotate(pose: LinkPose, vector: Vec3): Vec3 {
  const q = new Quaternion(pose.quaternion[0], pose.quaternion[1], pose.quaternion[2], pose.quaternion[3]);
  const result = new Vector3(vector[0], vector[1], vector[2]).applyQuaternion(q);
  return [result.x, result.y, result.z];
}

function model(overrides: Partial<RoboticsProject> = {}): RoboticsProject {
  return {
    schemaVersion: 1,
    name: "Test robot",
    links: [
      { id: "base", name: "Base", geometry: [{ kind: "box", size: [0.1, 0.1, 0.1] }] },
      { id: "tip", name: "Tip", geometry: [{ kind: "box", size: [0.05, 0.05, 0.05] }] },
    ],
    joints: [{
      id: "spin",
      name: "Spin",
      type: "revolute",
      parentLinkId: "base",
      childLinkId: "tip",
      origin: [0, 0, 0.1],
      axis: [0, 0, 1],
      limits: { minDeg: -180, maxDeg: 180 },
      homeDeg: 0,
    }],
    ...overrides,
  };
}

test("home pose puts the root at the origin and includes every link", () => {
  const pose = solveRobotPose(PAN_TILT_2DOF);
  assert.deepEqual(Object.keys(pose).sort(), ["base", "head", "yaw_stage"]);
  assert.deepEqual(pose.base.position, [0, 0, 0]);
  assert.deepEqual(pose.base.quaternion, [0, 0, 0, 1]);
  for (const link of PAN_TILT_2DOF.links) {
    assert.ok(pose[link.id], `${link.id} should have a pose`);
    for (const value of [...pose[link.id].position, ...pose[link.id].quaternion]) {
      assert.ok(Number.isFinite(value), "pose values must be finite");
    }
  }
});

test("pan-tilt fixture rotates a child around Z and composes the next joint", () => {
  const pose = solveRobotPose(PAN_TILT_2DOF, { yaw: 90, tilt: 0 });
  approxVec(pose.yaw_stage.position, [0, 0, 0.033], 1e-9, "yaw_stage.position");
  approxVec(rotate(pose.yaw_stage, [1, 0, 0]), [0, 1, 0], 1e-9, "yaw_stage x-axis");
  // Tilt origin is [0,0,0.043] in yaw_stage frame → world [0,0,0.076] when yaw=90.
  approxVec(pose.head.position, [0, 0, 0.076], 1e-9, "head.position");
  approxVec(rotate(pose.head, [0, 0, 1]), [0, 0, 1], 1e-9, "head z-axis");
});

test("tilt joint pitches the head about X at its origin", () => {
  const pose = solveRobotPose(PAN_TILT_2DOF, { yaw: 0, tilt: 90 });
  approxVec(pose.head.position, [0, 0, 0.076], 1e-9, "head.position");
  // Head local +Z (top of the mechanical head plate) rotates toward -Y for a +90° X rotation.
  approxVec(rotate(pose.head, [0, 0, 1]), [0, -1, 0], 1e-9, "head z-axis");
});

test("two-link planar chain composes positions and rotations", () => {
  const planar: RoboticsProject = {
    schemaVersion: 1,
    name: "Planar",
    links: [
      { id: "base", name: "Base", geometry: [{ kind: "box", size: [0.05, 0.05, 0.05] }] },
      { id: "link1", name: "Link 1", geometry: [{ kind: "box", size: [0.2, 0.02, 0.02] }] },
      { id: "link2", name: "Link 2", geometry: [{ kind: "box", size: [0.2, 0.02, 0.02] }] },
    ],
    joints: [
      { id: "j1", name: "J1", type: "revolute", parentLinkId: "base", childLinkId: "link1", origin: [0, 0, 0], axis: [0, 0, 1], limits: { minDeg: -180, maxDeg: 180 }, homeDeg: 0 },
      { id: "j2", name: "J2", type: "revolute", parentLinkId: "link1", childLinkId: "link2", origin: [0.2, 0, 0], axis: [0, 0, 1], limits: { minDeg: -180, maxDeg: 180 }, homeDeg: 0 },
    ],
  };
  const pose = solveRobotPose(planar, { j1: 90, j2: 0 });
  approxVec(pose.link1.position, [0, 0, 0], 1e-9, "link1.position");
  approxVec(rotate(pose.link1, [1, 0, 0]), [0, 1, 0], 1e-9, "link1 x-axis");
  approxVec(pose.link2.position, [0, 0.2, 0], 1e-9, "link2.position");
  approxVec(rotate(pose.link2, [1, 0, 0]), [0, 1, 0], 1e-9, "link2 x-axis");

  const bent = solveRobotPose(planar, { j1: 90, j2: 90 });
  approxVec(bent.link2.position, [0, 0.2, 0], 1e-9, "bent link2.position");
  approxVec(rotate(bent.link2, [1, 0, 0]), [-1, 0, 0], 1e-9, "bent link2 x-axis");
});

test("rotations about X and non-unit axes are normalized", () => {
  const poseX = solveRobotPose(model({ joints: [{ ...model().joints[0], axis: [1, 0, 0], homeDeg: 0 }] }), { spin: 90 });
  approxVec(poseX.tip.position, [0, 0, 0.1], 1e-9, "tip.position");
  approxVec(rotate(poseX.tip, [0, 0, 1]), [0, -1, 0], 1e-9, "tip z-axis");

  const unit = solveRobotPose(model(), { spin: 90 });
  const scaled = solveRobotPose(model({ joints: [{ ...model().joints[0], axis: [0, 0, 0.5] }] }), { spin: 90 });
  for (let index = 0; index < 4; index += 1) approx(scaled.tip.quaternion[index], unit.tip.quaternion[index], 1e-9, `quaternion[${index}]`);
});

test("arm fixture home pose composes the bent elbow", () => {
  const pose = solveRobotPose(ARM_3DOF);
  // waist origin z=0.040, shoulder origin z=0.076, elbow origin z=0.150 → 0.266 m up.
  approxVec(pose.turret.position, [0, 0, 0.04], 1e-9, "turret.position");
  approxVec(pose.upper_arm.position, [0, 0, 0.116], 1e-9, "upper_arm.position");
  approxVec(pose.forearm.position, [0, 0, 0.266], 1e-9, "forearm.position");
  // Elbow homeDeg=90 about +Y turns the forearm's local +Z toward +X.
  approxVec(rotate(pose.forearm, [0, 0, 1]), [1, 0, 0], 1e-9, "forearm z-axis");
});

test("joint angles clamp to limits and non-finite values fall back to home", () => {
  const elbow = ARM_3DOF.joints.find((joint) => joint.id === "elbow")!;
  assert.equal(clampJointAngle(elbow, 250), 180);
  assert.equal(clampJointAngle(elbow, -50), 0);
  assert.equal(clampJointAngle(elbow, Number.NaN), elbow.homeDeg);
  assert.equal(clampJointAngle(elbow, Number.POSITIVE_INFINITY), elbow.homeDeg);

  const clamped = clampJointAngles(ARM_3DOF, { waist: 500, shoulder: -500, elbow: Number.NaN });
  assert.deepEqual(clamped, { waist: 90, shoulder: -90, elbow: 90 });

  const over = solveRobotPose(ARM_3DOF, { elbow: 500 });
  const atLimit = solveRobotPose(ARM_3DOF, { elbow: 180 });
  approxVec(over.forearm.position, atLimit.forearm.position, 1e-9, "clamped forearm.position");
  approxVec(rotate(over.forearm, [0, 0, 1]), rotate(atLimit.forearm, [0, 0, 1]), 1e-9, "clamped forearm direction");
});

test("pose output is deterministic and JSON-serializable for every fixture", () => {
  for (const fixture of VALID_ROBOT_FIXTURES) {
    const angles = Object.fromEntries(fixture.joints.map((joint, index) => [joint.id, joint.homeDeg + index * 10]));
    const first = solveRobotPose(fixture, angles);
    const second = solveRobotPose(fixture, angles);
    assert.deepEqual(first, second);
    const json = JSON.stringify(first);
    assert.equal(json.includes("null"), false);
    assert.deepEqual(JSON.parse(json), first);
    for (const link of fixture.links) {
      const pose = first[link.id];
      assert.equal(pose.position.length, 3);
      assert.equal(pose.quaternion.length, 4);
      const norm = Math.hypot(...pose.quaternion);
      approx(norm, 1, 1e-9, `${link.id} quaternion norm`);
    }
  }
});
