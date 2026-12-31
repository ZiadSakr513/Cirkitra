import assert from "node:assert/strict";
import test from "node:test";
import loadMujoco from "@mujoco/mujoco";

import { ARM_3DOF, VALID_ROBOT_FIXTURES, cloneRobotFixture } from "./fixtures.ts";
import { ROBOTICS_SCHEMA_VERSION, type RoboticsProject } from "./schema.ts";
import {
  ROBOT_STATE_FLOATS_PER_BODY,
  ROBOT_STATE_FLOATS_PER_JOINT,
  RobotPhysicsSession,
  type MujocoRuntime,
} from "./simulation.ts";

const mujoco = await loadMujoco();
const runtime = mujoco as unknown as MujocoRuntime;
const DT = 0.001;

function stepFor(session: RobotPhysicsSession, seconds: number): void {
  const steps = Math.round(seconds / DT);
  for (let index = 0; index < steps; index += 1) session.step();
}

function angleDiff(a: number, b: number): number {
  return Math.abs(a - b);
}

test("rated servos hold every fixture's home pose under gravity", () => {
  for (const fixture of VALID_ROBOT_FIXTURES) {
    const session = new RobotPhysicsSession(runtime, fixture);
    try {
      stepFor(session, 2);
      const snapshot = session.getSnapshot();
      assert.equal(snapshot.contacts, 0, `${fixture.name} should hold without ground contact`);
      assert.equal(snapshot.servoPower, true);
      for (const joint of session.metadata.joints) {
        const state = snapshot.joints[joint.jointId];
        assert.ok(state, `missing snapshot for ${joint.jointId}`);
        assert.equal(state.enabled, true);
        assert.ok(
          angleDiff(state.angleDeg, joint.homeDeg) < 1,
          `${fixture.name}/${joint.jointId} should stay within 1° of home, got ${state.angleDeg.toFixed(2)}°`,
        );
        assert.ok(Math.abs(state.torqueNm) <= joint.actuator!.servo.maxTorqueNm + 1e-9);
        assert.ok(Number.isFinite(state.torqueNm));
      }
      assert.ok(Number.isFinite(snapshot.simTimeSec) && snapshot.simTimeSec > 1.9);
      assert.equal(Object.keys(snapshot.bodies).length, fixture.links.length);
      const bodyBuffer = new Float64Array(fixture.links.length * ROBOT_STATE_FLOATS_PER_BODY);
      const jointBuffer = new Float64Array(fixture.joints.length * ROBOT_STATE_FLOATS_PER_JOINT);
      session.writeBodyPoseBuffer(bodyBuffer);
      session.writeJointStateBuffer(jointBuffer);
      for (const value of [...bodyBuffer, ...jointBuffer]) assert.ok(Number.isFinite(value));
    } finally {
      session.dispose();
    }
  }
});

test("target changes move joints at roughly rated speed and settle", () => {
  const session = new RobotPhysicsSession(runtime, ARM_3DOF);
  try {
    stepFor(session, 0.5);
    const elbow = session.metadata.joints.find((joint) => joint.jointId === "elbow")!;
    assert.ok(elbow.actuator);
    const speedLimitDeg = elbow.actuator.servo.noLoadSpeedDegPerSec;
    session.setTarget("elbow", 20);
    let maxSpeedDeg = 0;
    let settledAtMs: number | null = null;
    for (let step = 1; step <= 2500; step += 1) {
      session.step();
      const speedDeg = Math.abs((session.data.qvel[elbow.dofIndex] * 180) / Math.PI);
      maxSpeedDeg = Math.max(maxSpeedDeg, speedDeg);
      const angle = (session.data.qpos[elbow.qposIndex] * 180) / Math.PI;
      if (settledAtMs === null && angleDiff(angle, 20) < 2) settledAtMs = step;
    }
    assert.ok(maxSpeedDeg > speedLimitDeg * 0.5, `expected real motion, got ${maxSpeedDeg}°/s`);
    assert.ok(
      maxSpeedDeg <= speedLimitDeg * 1.25,
      `expected speed near rated ${speedLimitDeg}°/s, got ${maxSpeedDeg.toFixed(1)}°/s`,
    );
    assert.ok(settledAtMs !== null && settledAtMs < 1500, `expected quick settlement, got ${settledAtMs} ms`);
    const snapshot = session.getSnapshot();
    assert.ok(angleDiff(snapshot.joints.elbow.angleDeg, 20) < 2, "elbow should settle near its target");
    // Unchanged joints stay near home.
    assert.ok(angleDiff(snapshot.joints.shoulder.angleDeg, 0) < 2);
    assert.ok(angleDiff(snapshot.joints.waist.angleDeg, 0) < 1);
  } finally {
    session.dispose();
  }
});

test("reducing actuator torque makes the arm sag under gravity", () => {
  const weakRobot = cloneRobotFixture(ARM_3DOF);
  for (const joint of weakRobot.joints) {
    if (joint.id === "shoulder" || joint.id === "elbow") joint.actuator!.maxTorqueNm = 0.04;
  }
  const weak = new RobotPhysicsSession(runtime, weakRobot);
  try {
    stepFor(weak, 2);
    const snapshot = weak.getSnapshot();
    assert.ok(
      Math.abs(snapshot.joints.shoulder.angleDeg - 0) > 30,
      `weak shoulder should sag, got ${snapshot.joints.shoulder.angleDeg.toFixed(1)}°`,
    );
    assert.ok(
      Math.abs(snapshot.joints.elbow.angleDeg - 90) > 20,
      `weak elbow should sag, got ${snapshot.joints.elbow.angleDeg.toFixed(1)}°`,
    );
    assert.ok(Math.abs(snapshot.joints.shoulder.torqueNm) <= 0.04 + 1e-9);
    assert.ok(Math.abs(snapshot.joints.elbow.torqueNm) <= 0.04 + 1e-9);
    assert.ok(snapshot.contacts > 0, "sagging arm should eventually touch the ground");

    const rated = new RobotPhysicsSession(runtime, ARM_3DOF);
    try {
      stepFor(rated, 2);
      const ratedSnapshot = rated.getSnapshot();
      assert.ok(Math.abs(ratedSnapshot.joints.shoulder.angleDeg) < 1);
      assert.ok(Math.abs(ratedSnapshot.joints.shoulder.angleDeg) < Math.abs(snapshot.joints.shoulder.angleDeg) - 20);
    } finally {
      rated.dispose();
    }
  } finally {
    weak.dispose();
  }
});

test("power off drops the arm, power on returns to targets, and reset restores home and targets", () => {
  const session = new RobotPhysicsSession(runtime, ARM_3DOF, {
    targets: { shoulder: 35, elbow: 70 },
  });
  try {
    stepFor(session, 1.5);
    const powered = session.getSnapshot();
    assert.ok(angleDiff(powered.joints.shoulder.angleDeg, 35) < 2);
    assert.ok(angleDiff(powered.joints.elbow.angleDeg, 70) < 2);
    assert.equal(powered.contacts, 0);

    session.setServoPower(false);
    stepFor(session, 1.5);
    const dropped = session.getSnapshot();
    assert.equal(dropped.servoPower, false);
    assert.ok(
      Math.abs(dropped.joints.shoulder.angleDeg - powered.joints.shoulder.angleDeg) > 20,
      `power-off shoulder should drop, got ${dropped.joints.shoulder.angleDeg.toFixed(1)}°`,
    );
    assert.ok(dropped.contacts > 0, "dropped arm should contact the ground");
    for (const joint of Object.values(dropped.joints)) {
      assert.equal(joint.enabled, false);
      assert.equal(joint.torqueNm, 0);
    }
    const bodyBuffer = new Float64Array(session.metadata.bodies.length * ROBOT_STATE_FLOATS_PER_BODY);
    session.writeBodyPoseBuffer(bodyBuffer);
    assert.ok([...bodyBuffer].every(Number.isFinite));

    session.setServoPower(true);
    stepFor(session, 2.5);
    const recovered = session.getSnapshot();
    assert.ok(angleDiff(recovered.joints.shoulder.angleDeg, 35) < 2, `should recover shoulder, got ${recovered.joints.shoulder.angleDeg}`);
    assert.ok(angleDiff(recovered.joints.elbow.angleDeg, 70) < 2, `should recover elbow, got ${recovered.joints.elbow.angleDeg}`);
    assert.equal(recovered.contacts, 0);

    session.reset();
    const reset = session.getSnapshot();
    assert.equal(reset.simTimeSec, 0);
    for (const joint of session.metadata.joints) {
      assert.ok(angleDiff(reset.joints[joint.jointId].angleDeg, joint.homeDeg) < 1e-6);
      assert.ok(angleDiff(reset.joints[joint.jointId].targetDeg, joint.homeDeg) < 1e-6);
      assert.ok(angleDiff(reset.targets[joint.jointId], joint.homeDeg) < 1e-6);
    }
    stepFor(session, 0.2);
    const afterReset = session.getSnapshot();
    for (const joint of session.metadata.joints) {
      assert.ok(angleDiff(afterReset.joints[joint.jointId].angleDeg, joint.homeDeg) < 1);
    }
  } finally {
    session.dispose();
  }
});

test("jointless static robots compile, reset, and step without keyframes", () => {
  const staticRobot: RoboticsProject = {
    schemaVersion: ROBOTICS_SCHEMA_VERSION,
    name: "Static plate",
    links: [
      {
        id: "base",
        name: "Base",
        parts: [{ kind: "plate", size: [0.1, 0.1, 0.02], origin: [0, 0, 0.01] }],
      },
    ],
    joints: [],
  };
  const session = new RobotPhysicsSession(runtime, staticRobot);
  try {
    assert.equal(session.metadata.keyframeName, null);
    stepFor(session, 0.2);
    session.setServoPower(false);
    session.reset();
    session.setServoPower(true);
    stepFor(session, 0.1);
    const snapshot = session.getSnapshot();
    assert.equal(snapshot.contacts, 0);
    assert.deepEqual(snapshot.joints, {});
    assert.deepEqual(snapshot.targets, {});
    assert.deepEqual(Object.keys(snapshot.bodies), ["base"]);
    assert.ok(snapshot.bodies.base.position.every(Number.isFinite));
    assert.ok(snapshot.bodies.base.quaternion.every(Number.isFinite));
    assert.ok(snapshot.simTimeSec > 0.09 && snapshot.simTimeSec < 0.2);
    assert.doesNotThrow(() => session.writeBodyPoseBuffer(new Float64Array(ROBOT_STATE_FLOATS_PER_BODY)));
    assert.doesNotThrow(() => session.writeJointStateBuffer(new Float64Array(0)));
  } finally {
    session.dispose();
  }
});

test("unactuated passive joints receive no torque and still step finitely", () => {
  const passiveRobot = cloneRobotFixture(ARM_3DOF);
  const elbow = passiveRobot.joints.find((joint) => joint.id === "elbow")!;
  delete elbow.actuator;
  const session = new RobotPhysicsSession(runtime, passiveRobot);
  try {
    const elbowMetadata = session.metadata.joints.find((joint) => joint.jointId === "elbow")!;
    assert.equal(elbowMetadata.actuator, null);
    stepFor(session, 0.5);
    const snapshot = session.getSnapshot();
    const passive = snapshot.joints.elbow;
    assert.equal(passive.enabled, false);
    assert.equal(passive.torqueNm, 0);
    assert.ok(Number.isFinite(passive.angleDeg));
    assert.ok(Math.abs(passive.angleDeg - 90) > 1, "unactuated elbow should fall under gravity");
    assert.equal(snapshot.joints.shoulder.enabled, true);
    assert.ok(Number.isFinite(snapshot.joints.shoulder.torqueNm));
    assert.ok(Number.isFinite(snapshot.bodies.forearm.position[2]));
  } finally {
    session.dispose();
  }
});

test("joint drives disable torque per joint and re-enable toward their targets", () => {
  const session = new RobotPhysicsSession(runtime, ARM_3DOF);
  try {
    stepFor(session, 0.2);
    const initial = session.getSnapshot();
    assert.equal(initial.joints.shoulder.enabled, true);
    assert.equal(initial.joints.elbow.enabled, true);

    session.setJointDrives({
      shoulder: { targetDeg: 0, enabled: false },
      elbow: { targetDeg: 90, enabled: false },
    });
    stepFor(session, 0.3);
    const limp = session.getSnapshot();
    assert.equal(limp.servoPower, true, "master power stays on while individual joints are inactive");
    assert.equal(session.isJointEnabled("shoulder"), false);
    assert.equal(session.isJointEnabled("waist"), true);
    assert.equal(limp.joints.shoulder.enabled, false);
    assert.equal(limp.joints.shoulder.torqueNm, 0);
    assert.equal(limp.joints.elbow.enabled, false);
    assert.equal(limp.joints.elbow.torqueNm, 0);
    assert.equal(limp.joints.waist.enabled, true);
    assert.ok(Math.abs(limp.joints.shoulder.angleDeg) > 5, "inactive shoulder should sag under gravity");

    session.setJointDrives({
      shoulder: { targetDeg: 0, enabled: true },
      elbow: { targetDeg: 90, enabled: true },
    });
    stepFor(session, 1.2);
    const recovered = session.getSnapshot();
    assert.equal(recovered.joints.shoulder.enabled, true);
    assert.equal(recovered.joints.elbow.enabled, true);
    assert.ok(Math.abs(recovered.joints.shoulder.angleDeg) < 5, `shoulder should hold again, got ${recovered.joints.shoulder.angleDeg}`);
    assert.ok(Number.isFinite(recovered.joints.shoulder.torqueNm));
    assert.ok(Math.abs(recovered.joints.shoulder.torqueNm) > 0);

    session.setJointDrives({ shoulder: { targetDeg: 999 } });
    assert.equal(session.getTarget("shoulder"), 100, "drive targets still clamp to joint limits");
  } finally {
    session.dispose();
  }
});

test("targets clamp to joint limits, buffers are size-checked, and disposal is guarded", () => {
  const session = new RobotPhysicsSession(runtime, ARM_3DOF, {
    targets: { shoulder: 999, elbow: -999 },
  });
  try {
    const snapshot = session.getSnapshot();
    assert.equal(snapshot.targets.shoulder, 100);
    assert.equal(snapshot.targets.elbow, -10);
    assert.equal(session.getTarget("shoulder"), 100);
    assert.throws(() => session.writeBodyPoseBuffer(new Float64Array(1)), /Body pose buffer/);
    assert.throws(() => session.writeJointStateBuffer(new Float64Array(1)), /Joint state buffer/);
  } finally {
    session.dispose();
  }
  assert.doesNotThrow(() => session.dispose());
  assert.throws(() => session.step(), /disposed/);
  assert.throws(() => session.getSnapshot(), /disposed/);
});
