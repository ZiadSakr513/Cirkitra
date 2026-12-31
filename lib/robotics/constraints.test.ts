import assert from "node:assert/strict";
import test from "node:test";
import loadMujoco from "@mujoco/mujoco";

import { validateGeneratedRobot } from "./ai/validate.ts";
import { compileRobotToMjcf } from "./compiler.ts";
import { PARALLELOGRAM_ARM_4DOF, QUADRUPED_8DOF } from "./fixtures.ts";
import { mat3FromQuat, mat3Vec, vecAdd, type Quat } from "./math.ts";
import { safeParseRoboticsProject, type Vec3 } from "./schema.ts";
import { RobotPhysicsSession, type MujocoRuntime } from "./simulation.ts";
import { exportRobotUrdfBundle } from "./urdf.ts";
import type { CircuitProject } from "../circuit/types.ts";

const mujoco = await loadMujoco();
const runtime = mujoco as unknown as MujocoRuntime;

function circuitFrom(servos: Array<[id: string, type: string]>): CircuitProject {
  return {
    schemaVersion: 1,
    id: "test-circuit",
    name: "Test circuit",
    description: "",
    board: "arduino-uno",
    components: [
      { id: "uno", type: "arduino-uno", label: "Arduino Uno", x: 0, y: 0 },
      ...servos.map(([id, type], index) => ({ id, type, label: `${id} servo`, x: 100 + index * 20, y: 100 })),
    ],
    connections: [],
    code: "",
  } as unknown as CircuitProject;
}

const PARALLELOGRAM_CIRCUIT = circuitFrom([
  ["servo_waist", "mg996r-servo"],
  ["servo_shoulder", "mg996r-servo"],
  ["servo_wrist", "sg90-servo"],
  ["servo_gripper", "sg90-servo"],
]);
const PARALLELOGRAM_PROMPT = "Create a parallelogram robot arm with 4 servos and a gripper";

const QUADRUPED_CIRCUIT = circuitFrom([
  ["servo_hip_front_left", "servo"],
  ["servo_knee_front_left", "servo"],
  ["servo_hip_front_right", "servo"],
  ["servo_knee_front_right", "servo"],
  ["servo_hip_rear_left", "servo"],
  ["servo_knee_rear_left", "servo"],
  ["servo_hip_rear_right", "servo"],
  ["servo_knee_rear_right", "servo"],
]);

function worldPoint(body: { position: Vec3; quaternion: [number, number, number, number] }, local: Vec3): Vec3 {
  return vecAdd(body.position, mat3Vec(mat3FromQuat(body.quaternion as Quat), local));
}

test("schema validates constraint definitions and references", () => {
  const good = safeParseRoboticsProject(PARALLELOGRAM_ARM_4DOF);
  assert.equal(good.success, true, good.success ? "" : JSON.stringify(good.issues));
  const quadruped = safeParseRoboticsProject(QUADRUPED_8DOF);
  assert.equal(quadruped.success, true, quadruped.success ? "" : JSON.stringify(quadruped.issues));

  const badRef = structuredClone(PARALLELOGRAM_ARM_4DOF);
  if (badRef.constraints?.[0]?.type === "hinge") badRef.constraints[0].linkB = "missing_link";
  const badRefParsed = safeParseRoboticsProject(badRef);
  assert.equal(badRefParsed.success, false);
  if (!badRefParsed.success) {
    assert.ok(badRefParsed.issues.some((issue) => /Unknown link "missing_link"/.test(issue.message)), JSON.stringify(badRefParsed.issues));
  }

  const badGear = structuredClone(PARALLELOGRAM_ARM_4DOF);
  badGear.constraints = [{ id: "g", type: "gear", jointA: "waist", jointB: "missing_joint", ratio: 1 }];
  const badGearParsed = safeParseRoboticsProject(badGear);
  assert.equal(badGearParsed.success, false);
  if (!badGearParsed.success) {
    assert.ok(badGearParsed.issues.some((issue) => /Unknown joint "missing_joint"/.test(issue.message)), JSON.stringify(badGearParsed.issues));
  }

  const zeroAxis = structuredClone(PARALLELOGRAM_ARM_4DOF);
  if (zeroAxis.constraints?.[0]?.type === "hinge") zeroAxis.constraints[0].axis = [0, 0, 0];
  const zeroAxisParsed = safeParseRoboticsProject(zeroAxis);
  assert.equal(zeroAxisParsed.success, false);
  if (!zeroAxisParsed.success) {
    assert.ok(zeroAxisParsed.issues.some((issue) => /axis must be non-zero/.test(issue.message)), JSON.stringify(zeroAxisParsed.issues));
  }

  const selfLink = structuredClone(PARALLELOGRAM_ARM_4DOF);
  if (selfLink.constraints?.[0] && selfLink.constraints[0].type !== "gear") selfLink.constraints[0].linkB = "level_rod";
  const selfLinkParsed = safeParseRoboticsProject(selfLink);
  assert.equal(selfLinkParsed.success, false);
  if (!selfLinkParsed.success) {
    assert.ok(selfLinkParsed.issues.some((issue) => /two different links/.test(issue.message)), JSON.stringify(selfLinkParsed.issues));
  }
});

test("hinge closure compiles to twin connect equalities and loop contact exclusions", () => {
  const compiled = compileRobotToMjcf(PARALLELOGRAM_ARM_4DOF);
  assert.equal(compiled.metadata.constraints.length, 1);
  const constraint = compiled.metadata.constraints[0]!;
  assert.equal(constraint.id, "tip_hinge");
  assert.equal(constraint.type, "hinge");
  assert.equal(constraint.equalityNames.length, 2);
  assert.equal(constraint.worldAnchors.length, 2);
  assert.match(compiled.xml, /<equality>/);
  assert.match(compiled.xml, /<connect name="constraint_tip_hinge_a" body1="link_level_rod" body2="link_forearm" anchor="0 0\.014 0\.12"/);
  assert.match(compiled.xml, /<connect name="constraint_tip_hinge_b" body1="link_level_rod" body2="link_forearm" anchor="0 -0\.014 0\.12"/);
  assert.match(compiled.xml, /<exclude body1="link_level_rod" body2="link_forearm"\/>/);
  assert.equal(compiled.metadata.joints.length, 5, "passive loop joints still compile as sliders/hinges");

  const quadruped = compileRobotToMjcf(QUADRUPED_8DOF);
  assert.equal(quadruped.metadata.joints.length, 8);
  assert.equal(quadruped.metadata.constraints.length, 0);
  assert.doesNotMatch(quadruped.xml, /<equality>/);
  assert.match(quadruped.xml, /<freejoint name="free_root"\/>/);

  const urdf = exportRobotUrdfBundle(PARALLELOGRAM_ARM_4DOF);
  assert.match(urdf.urdf, /URDF cannot represent closed loops/);
  assert.match(urdf.urdf, /tip_hinge/);
  assert.match(urdf.urdf, /<joint name="elbow" type="revolute">/);
});

test("parallelogram arm keeps its forearm level while shoulder sweeps through its range", () => {
  const session = new RobotPhysicsSession(runtime, PARALLELOGRAM_ARM_4DOF, {
    targets: { shoulder: 42, waist: 20, wrist_roll: 30 },
  });
  try {
    for (let step = 0; step < 1800; step += 1) session.step();
    let snapshot = session.getSnapshot();
    assert.equal(snapshot.contacts, 0);
    const shoulder = snapshot.joints.shoulder!.angleDeg;
    const elbow = snapshot.joints.elbow!.angleDeg;
    const rodPivot = snapshot.joints.rod_pivot!.angleDeg;
    assert.ok(Math.abs(shoulder - 42) < 3, `shoulder tracks target (${shoulder.toFixed(1)})`);
    assert.ok(Math.abs(elbow + shoulder) < 3, `passive elbow follows -shoulder (shoulder ${shoulder.toFixed(1)}, elbow ${elbow.toFixed(1)})`);
    assert.ok(Math.abs(rodPivot - shoulder) < 3, `passive rod pivot follows +shoulder (${rodPivot.toFixed(1)})`);
    // Forearm stays level while the waist yaws: its local X (tool) and Y axes
    // have no world-Z tilt, i.e. only rotation about world Z remains.
    const forearmRotation = mat3FromQuat(snapshot.bodies.forearm!.quaternion as Quat);
    const toolAxisWorldZ = mat3Vec(forearmRotation, [1, 0, 0])[2];
    const forearmUpWorldZ = mat3Vec(forearmRotation, [0, 1, 0])[2];
    assert.ok(Math.abs(toolAxisWorldZ) < 0.05 && Math.abs(forearmUpWorldZ) < 0.05, `forearm stays horizontal: tool z ${toolAxisWorldZ.toFixed(3)}, up z ${forearmUpWorldZ.toFixed(3)}`);
    const anchorA = worldPoint(snapshot.bodies.level_rod!, [0, 0, 0.12]);
    const anchorB = worldPoint(snapshot.bodies.forearm!, [0.065, 0, 0]);
    const residual = Math.hypot(anchorA[0] - anchorB[0], anchorA[1] - anchorB[1], anchorA[2] - anchorB[2]);
    assert.ok(residual < 0.012, `hinge closure residual stays small during motion (${residual.toFixed(4)} m)`);
    const tipHeight = anchorB[2];
    assert.ok(tipHeight > 0.2, "forearm tip is raised by shoulder motion");

    // Swing the shoulder the other way; the loop must stay closed and level.
    session.setJointDrives({ shoulder: { targetDeg: -35, enabled: true }, waist: { targetDeg: 0, enabled: true }, wrist_roll: { targetDeg: 0, enabled: true } });
    for (let step = 0; step < 2200; step += 1) session.step();
    snapshot = session.getSnapshot();
    const shoulderLow = snapshot.joints.shoulder!.angleDeg;
    const elbowLow = snapshot.joints.elbow!.angleDeg;
    assert.ok(shoulderLow < -25, `shoulder sweeps negative (${shoulderLow.toFixed(1)})`);
    assert.ok(Math.abs(elbowLow + shoulderLow) < 4, `loop holds on negative sweep (shoulder ${shoulderLow.toFixed(1)}, elbow ${elbowLow.toFixed(1)})`);
    const lowRotation = mat3FromQuat(snapshot.bodies.forearm!.quaternion as Quat);
    const lowToolZ = mat3Vec(lowRotation, [1, 0, 0])[2];
    const lowUpZ = mat3Vec(lowRotation, [0, 1, 0])[2];
    assert.ok(Math.abs(lowToolZ) < 0.06 && Math.abs(lowUpZ) < 0.06, `forearm stays horizontal on negative sweep: tool z ${lowToolZ.toFixed(3)}, up z ${lowUpZ.toFixed(3)}`);
    const lowA = worldPoint(snapshot.bodies.level_rod!, [0, 0, 0.12]);
    const lowB = worldPoint(snapshot.bodies.forearm!, [0.065, 0, 0]);
    const lowResidual = Math.hypot(lowA[0] - lowB[0], lowA[1] - lowB[1], lowA[2] - lowB[2]);
    assert.ok(lowResidual < 0.015, `hinge closure residual on negative sweep (${lowResidual.toFixed(4)} m)`);
  } finally {
    session.dispose();
  }
});

test("gear constraints couple joints (qB = offset + ratio * qA) and validate at home", async () => {
  const geared = structuredClone(PARALLELOGRAM_ARM_4DOF);
  geared.constraints = [{ id: "gear_loop", type: "gear", jointA: "shoulder", jointB: "elbow", ratio: -1, offset: 0 }];
  const compiled = compileRobotToMjcf(geared);
  assert.match(compiled.xml, /<joint name="constraint_gear_loop" joint1="joint_elbow" joint2="joint_shoulder" polycoef="0 -1 0 0 0"/);

  const session = new RobotPhysicsSession(runtime, geared, { targets: { shoulder: 30, rod_pivot: 0 } });
  try {
    for (let step = 0; step < 1600; step += 1) session.step();
    const snapshot = session.getSnapshot();
    assert.ok(Math.abs(snapshot.joints.shoulder!.angleDeg - 30) < 3, `shoulder drives (${snapshot.joints.shoulder!.angleDeg.toFixed(1)})`);
    assert.ok(Math.abs(snapshot.joints.elbow!.angleDeg + snapshot.joints.shoulder!.angleDeg) < 2.5, `gear couples elbow to -shoulder (${snapshot.joints.elbow!.angleDeg.toFixed(1)})`);
  } finally {
    session.dispose();
  }

  const wrongOffset = structuredClone(PARALLELOGRAM_ARM_4DOF);
  wrongOffset.constraints = [{ id: "gear_loop", type: "gear", jointA: "shoulder", jointB: "elbow", ratio: -1, offset: 25 }];
  const rejected = await validateGeneratedRobot(wrongOffset, {
    circuitProject: PARALLELOGRAM_CIRCUIT,
    prompt: PARALLELOGRAM_PROMPT,
    skipPhysicsProbe: true,
  });
  assert.equal(rejected.ok, false);
  if (!rejected.ok) {
    assert.ok(rejected.issues.some((issue) => /gear constraint "gear_loop" is not satisfied at home.*Set offset to 0/.test(issue)), JSON.stringify(rejected.issues));
  }
});

test("constrained robots validate: parallelogram arm accepts passive loop joints, bad anchors and unlocked passive joints fail", async () => {
  const valid = await validateGeneratedRobot(PARALLELOGRAM_ARM_4DOF, {
    circuitProject: PARALLELOGRAM_CIRCUIT,
    prompt: PARALLELOGRAM_PROMPT,
  });
  assert.equal(valid.ok, true, valid.ok ? "" : JSON.stringify(valid.issues));

  const badAnchor = structuredClone(PARALLELOGRAM_ARM_4DOF);
  if (badAnchor.constraints?.[0] && badAnchor.constraints[0].type !== "gear") badAnchor.constraints[0].anchorB = [0.08, 0, 0];
  const badAnchorResult = await validateGeneratedRobot(badAnchor, {
    circuitProject: PARALLELOGRAM_CIRCUIT,
    prompt: PARALLELOGRAM_PROMPT,
    skipPhysicsProbe: true,
  });
  assert.equal(badAnchorResult.ok, false);
  if (!badAnchorResult.ok) {
    assert.ok(badAnchorResult.issues.some((issue) => /tip_hinge.*anchors do not meet at the home pose/.test(issue)), JSON.stringify(badAnchorResult.issues));
  }

  const noLoop = structuredClone(PARALLELOGRAM_ARM_4DOF);
  delete noLoop.constraints;
  const noLoopResult = await validateGeneratedRobot(noLoop, {
    circuitProject: PARALLELOGRAM_CIRCUIT,
    prompt: PARALLELOGRAM_PROMPT,
    skipPhysicsProbe: true,
  });
  assert.equal(noLoopResult.ok, false);
  if (!noLoopResult.ok) {
    assert.ok(noLoopResult.issues.some((issue) => /passive joints inside a closed constraint loop/.test(issue)), JSON.stringify(noLoopResult.issues));
  }
});

test("headless quadruped stands level on four feet and cycles a stable stepping gait", async () => {
  const validation = await validateGeneratedRobot(QUADRUPED_8DOF, {
    circuitProject: QUADRUPED_CIRCUIT,
    prompt: "Create a headless quadruped robot with 8 servos.",
  });
  assert.equal(validation.ok, true, validation.ok ? "" : JSON.stringify(validation.issues));

  const session = new RobotPhysicsSession(runtime, QUADRUPED_8DOF);
  try {
    for (let step = 0; step < 1000; step += 1) session.step();
    let snapshot = session.getSnapshot();
    assert.ok(snapshot.contacts >= 3, `quadruped stands on its feet (contacts ${snapshot.contacts})`);
    const standingQuat = snapshot.bodies.body!.quaternion;
    const standingTilt = 2 * Math.acos(Math.min(1, Math.abs(standingQuat[0])));
    assert.ok(standingTilt < 0.08, `body stands level (tilt ${standingTilt.toFixed(3)} rad)`);
    assert.ok(Math.abs(snapshot.bodies.body!.position[2]) < 0.03, `body stays at standing height (${snapshot.bodies.body!.position[2].toFixed(3)})`);

    const tags = ["front_left", "rear_right", "front_right", "rear_left"] as const;
    const homeDrives = Object.fromEntries(tags.flatMap((tag) => [
      [`hip_${tag}`, { targetDeg: 35, enabled: true }],
      [`knee_${tag}`, { targetDeg: -70, enabled: true }],
    ]));
    let maxTilt = standingTilt;
    let liftedKneeReached = false;
    for (let cycle = 0; cycle < 2; cycle += 1) {
      for (const tag of tags) {
        session.setJointDrives({
          ...homeDrives,
          [`knee_${tag}`]: { targetDeg: -88, enabled: true },
          [`hip_${tag}`]: { targetDeg: 28, enabled: true },
        });
        for (let step = 0; step < 170; step += 1) session.step();
        let phase = session.getSnapshot();
        if (phase.joints[`knee_${tag}`]!.angleDeg < -82) liftedKneeReached = true;
        const q = phase.bodies.body!.quaternion;
        maxTilt = Math.max(maxTilt, 2 * Math.acos(Math.min(1, Math.abs(q[0]))));
        assert.ok(phase.contacts >= 2, `feet stay planted while ${tag} lifts (contacts ${phase.contacts})`);
        assert.ok(phase.bodies.body!.position[2] > -0.04, `body does not sink during gait (${phase.bodies.body!.position[2].toFixed(3)})`);
        session.setJointDrives(homeDrives);
        for (let step = 0; step < 170; step += 1) session.step();
        phase = session.getSnapshot();
        const q2 = phase.bodies.body!.quaternion;
        maxTilt = Math.max(maxTilt, 2 * Math.acos(Math.min(1, Math.abs(q2[0]))));
      }
    }
    assert.ok(liftedKneeReached, "gait phases reach the lifted-knee target");
    assert.ok(maxTilt < 0.18, `gait keeps body upright (max tilt ${maxTilt.toFixed(3)} rad)`);
    snapshot = session.getSnapshot();
    assert.ok(snapshot.contacts >= 2);
    assert.ok(snapshot.bodies.body!.position[2] > -0.03 && snapshot.bodies.body!.position[2] < 0.05);
    assert.ok(Number.isFinite(snapshot.bodies.body!.position[0]));
  } finally {
    session.dispose();
  }
});

test("quadruped fixture stays headless and reference-grounded", () => {
  const names = QUADRUPED_8DOF.links.flatMap((link) => [link.id, link.name, ...link.parts.flatMap((part) => [part.kind])]);
  const normalized = names.map((name) => name.toLowerCase().replaceAll("headless", ""));
  assert.ok(!normalized.some((name) => /\b(head|neck|face)\b/.test(name)), `no head/neck geometry: ${names.join(",")}`);
  assert.equal(QUADRUPED_8DOF.joints.length, 8);
  assert.equal(QUADRUPED_8DOF.mobile, true);
  const requiredIds = new Set(QUADRUPED_8DOF.joints.flatMap((joint) => joint.actuator ? [joint.actuator.componentId] : []));
  assert.equal(requiredIds.size, 8);
});
