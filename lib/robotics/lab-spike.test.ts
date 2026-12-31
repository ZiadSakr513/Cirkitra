import assert from "node:assert/strict";
import test from "node:test";
import loadMujoco, { type MjModel } from "@mujoco/mujoco";

import {
  degreesToRadians,
  LAB_ARM,
  LAB_ARM_XML,
  radiansToDegrees,
  servoMotorTorque,
} from "./lab-spike.ts";

const mujoco = await loadMujoco();

const DEFAULT_TARGETS = {
  shoulderDeg: LAB_ARM.defaultTargetDeg.shoulder,
  elbowDeg: LAB_ARM.defaultTargetDeg.elbow,
};

function idOf(model: MjModel, kind: { value: number }, name: string): number {
  const id = mujoco.mj_name2id(model, kind.value, name);
  assert.ok(id >= 0, `missing MuJoCo element ${name}`);
  return id;
}

function createHarness() {
  const model = mujoco.MjModel.from_xml_string(LAB_ARM_XML);
  const data = new mujoco.MjData(model);
  const shoulderJointId = idOf(model, mujoco.mjtObj.mjOBJ_JOINT, LAB_ARM.joints.shoulder);
  const elbowJointId = idOf(model, mujoco.mjtObj.mjOBJ_JOINT, LAB_ARM.joints.elbow);
  const shoulderActuatorId = idOf(model, mujoco.mjtObj.mjOBJ_ACTUATOR, LAB_ARM.actuators.shoulder);
  const elbowActuatorId = idOf(model, mujoco.mjtObj.mjOBJ_ACTUATOR, LAB_ARM.actuators.elbow);
  const upperBodyId = idOf(model, mujoco.mjtObj.mjOBJ_BODY, LAB_ARM.bodies.upperArm);
  const forearmBodyId = idOf(model, mujoco.mjtObj.mjOBJ_BODY, LAB_ARM.bodies.forearm);
  const qposAdr = {
    shoulder: model.jnt_qposadr[shoulderJointId],
    elbow: model.jnt_qposadr[elbowJointId],
  };
  const dofAdr = {
    shoulder: model.jnt_dofadr[shoulderJointId],
    elbow: model.jnt_dofadr[elbowJointId],
  };

  const reset = () => {
    data.qpos.fill(0);
    data.qvel.fill(0);
    data.ctrl.fill(0);
    data.time = 0;
    data.qpos[qposAdr.shoulder] = degreesToRadians(LAB_ARM.homeDeg.shoulder);
    data.qpos[qposAdr.elbow] = degreesToRadians(LAB_ARM.homeDeg.elbow);
    mujoco.mj_forward(model, data);
  };

  const setGravity = (enabled: boolean) => {
    (model.opt.gravity as Float64Array).set([0, 0, enabled ? LAB_ARM.gravity : 0]);
  };

  const step = (
    seconds: number,
    targets: { shoulderDeg: number; elbowDeg: number },
    torqueLimitNm: number,
  ) => {
    const steps = Math.round(seconds / LAB_ARM.timeStepSeconds);
    for (let index = 0; index < steps; index += 1) {
      data.ctrl[shoulderActuatorId] = servoMotorTorque({
        currentAngleRad: data.qpos[qposAdr.shoulder],
        angularVelocityRad: data.qvel[dofAdr.shoulder],
        targetDeg: targets.shoulderDeg,
        torqueLimitNm,
      });
      data.ctrl[elbowActuatorId] = servoMotorTorque({
        currentAngleRad: data.qpos[qposAdr.elbow],
        angularVelocityRad: data.qvel[dofAdr.elbow],
        targetDeg: targets.elbowDeg,
        torqueLimitNm,
      });
      mujoco.mj_step(model, data);
    }
  };

  return {
    model,
    data,
    qposAdr,
    dofAdr,
    upperBodyId,
    forearmBodyId,
    reset,
    setGravity,
    step,
    anglesDeg: () => ({
      shoulder: radiansToDegrees(data.qpos[qposAdr.shoulder]),
      elbow: radiansToDegrees(data.qpos[qposAdr.elbow]),
    }),
    dispose: () => {
      data.delete();
      model.delete();
    },
  };
}

function assertFiniteState(harness: ReturnType<typeof createHarness>) {
  const { data, upperBodyId, forearmBodyId } = harness;
  for (const value of [...data.qpos, ...data.qvel, ...data.ctrl]) {
    assert.ok(Number.isFinite(value), "joint state must be finite");
  }
  for (const bodyId of [upperBodyId, forearmBodyId]) {
    for (const value of data.xpos.slice(bodyId * 3, bodyId * 3 + 3)) {
      assert.ok(Number.isFinite(value), "body position must be finite");
    }
    for (const value of data.xquat.slice(bodyId * 4, bodyId * 4 + 4)) {
      assert.ok(Number.isFinite(value), "body quaternion must be finite");
    }
  }
}

test("Phase 1 lab MJCF compiles with the expected bodies, joints and motors", () => {
  const harness = createHarness();
  try {
    assert.equal(harness.model.nq, 2);
    assert.equal(harness.model.nv, 2);
    assert.equal(harness.model.nu, 2);
    assert.equal(harness.model.nbody, 3);
    harness.reset();
    const angles = harness.anglesDeg();
    assert.ok(Math.abs(angles.shoulder - LAB_ARM.homeDeg.shoulder) < 1e-9);
    assert.ok(Math.abs(angles.elbow - LAB_ARM.homeDeg.elbow) < 1e-9);
    assertFiniteState(harness);
  } finally {
    harness.dispose();
  }
});

test("unpowered arm falls under gravity and reset restores the home pose", () => {
  const harness = createHarness();
  try {
    harness.reset();
    harness.setGravity(true);
    harness.step(2, DEFAULT_TARGETS, 0);
    const fallen = harness.anglesDeg();
    assert.ok(
      Math.abs(fallen.shoulder - LAB_ARM.homeDeg.shoulder) > 30,
      `expected the unpowered shoulder to fall, got ${fallen.shoulder.toFixed(2)}°`,
    );
    assert.ok(Math.abs(fallen.elbow - LAB_ARM.homeDeg.elbow) > 10, "expected the unpowered elbow to fall");
    assert.ok(harness.data.ncon > 0, "expected the falling arm to contact the ground");
    assert.ok(Math.abs(fallen.shoulder) <= LAB_ARM.jointLimitDeg + 1e-6);
    assert.ok(Math.abs(fallen.elbow) <= LAB_ARM.jointLimitDeg + 1e-6);
    assertFiniteState(harness);

    harness.reset();
    const home = harness.anglesDeg();
    assert.ok(Math.abs(home.shoulder - LAB_ARM.homeDeg.shoulder) < 1e-9);
    assert.ok(Math.abs(home.elbow - LAB_ARM.homeDeg.elbow) < 1e-9);
    assert.equal(harness.data.time, 0);
  } finally {
    harness.dispose();
  }
});

test("torque-limited controller holds the target with enough torque and sags with too little", () => {
  const harness = createHarness();
  try {
    harness.reset();
    harness.setGravity(true);
    harness.step(4, DEFAULT_TARGETS, LAB_ARM.torqueLimit.default);
    const held = harness.anglesDeg();
    assert.ok(
      Math.abs(held.shoulder - LAB_ARM.defaultTargetDeg.shoulder) < 4,
      `strong shoulder did not reach target: ${held.shoulder.toFixed(2)}°`,
    );
    assert.ok(
      Math.abs(held.elbow - LAB_ARM.defaultTargetDeg.elbow) < 2,
      `strong elbow did not reach target: ${held.elbow.toFixed(2)}°`,
    );
    assertFiniteState(harness);

    harness.reset();
    harness.setGravity(true);
    harness.step(4, DEFAULT_TARGETS, 0.25);
    const weak = harness.anglesDeg();
    assert.ok(
      weak.shoulder > LAB_ARM.defaultTargetDeg.shoulder + 20,
      `weak shoulder should sag well below target, got ${weak.shoulder.toFixed(2)}°`,
    );
    assert.ok(weak.shoulder > held.shoulder + 15, "weaker torque limit must sag more than rated torque");
    assertFiniteState(harness);
  } finally {
    harness.dispose();
  }
});

test("gravity toggle removes load and stepping is deterministic", () => {
  const first = createHarness();
  const second = createHarness();
  try {
    for (const harness of [first, second]) {
      harness.reset();
      harness.setGravity(true);
      harness.step(1, DEFAULT_TARGETS, LAB_ARM.torqueLimit.default);
    }
    for (let index = 0; index < first.data.qpos.length; index += 1) {
      assert.ok(
        Math.abs(first.data.qpos[index] - second.data.qpos[index]) < 1e-12,
        "identical simulations must produce identical joint positions",
      );
    }

    first.reset();
    first.setGravity(false);
    first.step(1, DEFAULT_TARGETS, 0);
    const weightless = first.anglesDeg();
    assert.ok(Math.abs(weightless.shoulder - LAB_ARM.homeDeg.shoulder) < 1e-6);
    assert.ok(Math.abs(weightless.elbow - LAB_ARM.homeDeg.elbow) < 1e-6);
    assertFiniteState(first);
  } finally {
    first.dispose();
    second.dispose();
  }
});

test("servoMotorTorque clamps torque, obeys zero limit and rejects non-finite input", () => {
  assert.equal(
    servoMotorTorque({
      currentAngleRad: 0,
      angularVelocityRad: 0,
      targetDeg: 90,
      torqueLimitNm: 0,
    }),
    0,
  );
  const positive = servoMotorTorque({
    currentAngleRad: 0,
    angularVelocityRad: 0,
    targetDeg: 90,
    torqueLimitNm: 2.5,
  });
  assert.equal(positive, 2.5);
  const negative = servoMotorTorque({
    currentAngleRad: 0,
    angularVelocityRad: 0,
    targetDeg: -90,
    torqueLimitNm: 1.25,
  });
  assert.equal(negative, -1.25);
  assert.equal(
    servoMotorTorque({
      currentAngleRad: Number.NaN,
      angularVelocityRad: 0,
      targetDeg: 30,
      torqueLimitNm: 2,
    }),
    0,
  );
});
