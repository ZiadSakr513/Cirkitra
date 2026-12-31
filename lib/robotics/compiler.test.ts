import assert from "node:assert/strict";
import test from "node:test";
import loadMujoco, { type MjData, type MjModel } from "@mujoco/mujoco";

import { compileRobotToMjcf, ROBOTICS_COMPILE_DEFAULTS } from "./compiler.ts";
import { ARM_3DOF, PAN_TILT_2DOF, VALID_ROBOT_FIXTURES, cloneRobotFixture } from "./fixtures.ts";
import { RoboticsValidationError, ROBOTICS_SCHEMA_VERSION, type RoboticsProject } from "./schema.ts";

const mujoco = await loadMujoco();

function compileModel(robot: RoboticsProject) {
  const compiled = compileRobotToMjcf(robot);
  const model = mujoco.MjModel.from_xml_string(compiled.xml);
  const data = new mujoco.MjData(model);
  return {
    compiled,
    model,
    data,
    dispose: () => {
      data.delete();
      model.delete();
    },
  };
}

function idOf(model: MjModel, kind: { value: number }, name: string): number {
  const id = mujoco.mj_name2id(model, kind.value, name);
  assert.ok(id >= 0, `missing MuJoCo element ${name}`);
  return id;
}

function approx(actual: number, expected: number, epsilon = 1e-9, label = "") {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${label} expected ${expected}, got ${actual}`);
}

function assertFiniteModelState(model: MjModel, data: MjData) {
  for (const value of data.qpos) assert.ok(Number.isFinite(value), "qpos must be finite");
  for (const value of data.qvel) assert.ok(Number.isFinite(value), "qvel must be finite");
  for (let body = 0; body < model.nbody; body += 1) {
    for (let axis = 0; axis < 3; axis += 1) {
      assert.ok(Number.isFinite(data.xpos[body * 3 + axis]), "body xpos must be finite");
    }
    for (let axis = 0; axis < 4; axis += 1) {
      assert.ok(Number.isFinite(data.xquat[body * 4 + axis]), "body xquat must be finite");
    }
  }
}

test("compiles every fixture deterministically with stable names and metadata", () => {
  for (const fixture of VALID_ROBOT_FIXTURES) {
    const first = compileRobotToMjcf(fixture);
    const second = compileRobotToMjcf(cloneRobotFixture(fixture));
    assert.equal(first.xml, second.xml, `${fixture.name} XML must be deterministic`);
    assert.deepEqual(first.metadata, second.metadata, `${fixture.name} metadata must be deterministic`);

    assert.ok(first.xml.includes(`<mujoco model="${fixture.name}">`));
    assert.ok(first.xml.includes('name="floor"'));
    assert.ok(first.xml.includes("<keyframe>"));
    assert.equal(first.metadata.floorGeomName, "floor");
    assert.equal(first.metadata.keyframeName, "home");
    assert.equal(first.metadata.bodies.length, fixture.links.length);
    assert.equal(first.metadata.joints.length, fixture.joints.length);
    assert.equal(first.metadata.homeQposRad.length, fixture.joints.length);
    assert.ok(first.metadata.totalMassKg > 0);

    const actuators = first.metadata.joints.filter((joint) => joint.actuator !== null);
    for (const body of first.metadata.bodies) {
      assert.equal(body.bodyName, `link_${body.linkId}`);
      assert.ok(first.xml.includes(`<body name="${body.bodyName}"`));
      assert.ok(body.geomNames.length > 0);
      for (const geomName of body.geomNames) assert.ok(first.xml.includes(`name="${geomName}"`));
    }
    for (const joint of first.metadata.joints) {
      assert.equal(joint.jointName, `joint_${joint.jointId}`);
      assert.ok(first.xml.includes(`<joint name="${joint.jointName}"`));
      if (joint.actuator) assert.ok(first.xml.includes(`<motor name="${joint.actuator.motorName}"`));
    }
    assert.equal(first.metadata.bodies[0].parentLinkId, null, "root body must be emitted first");
    assert.equal(first.metadata.bodies[0].jointId, null);
    assert.deepEqual(
      first.metadata.joints.map((joint) => joint.qposIndex).sort((a, b) => a - b),
      first.metadata.joints.map((_, index) => index),
    );
    assert.deepEqual(
      actuators.map((joint) => joint.actuator!.actuatorIndex).sort((a, b) => a - b),
      actuators.map((_, index) => index),
    );
  }
});

test("compiled metadata addresses match MuJoCo model indices, inertia, limits, and keyframes", () => {
  for (const fixture of VALID_ROBOT_FIXTURES) {
    const { compiled, model, data, dispose } = compileModel(fixture);
    try {
      const { metadata, xml } = compiled;
      assert.equal(model.nq, fixture.joints.length);
      assert.equal(model.nv, fixture.joints.length);
      assert.equal(model.nu, metadata.joints.filter((joint) => joint.actuator).length);
      assert.equal(model.nbody, fixture.links.length + 1);
      assert.equal(model.nkey, 1);
      assert.equal(xml.includes(metadata.modelName), true);

      for (const body of metadata.bodies) {
        const bodyId = idOf(model, mujoco.mjtObj.mjOBJ_BODY, body.bodyName);
        approx(model.body_mass[bodyId], body.massKg, 1e-6, `${fixture.name}/${body.linkId} mass`);
        const expectedTrace = body.inertiaKgM2.ixx + body.inertiaKgM2.iyy + body.inertiaKgM2.izz;
        const actualTrace =
          model.body_inertia[bodyId * 3] +
          model.body_inertia[bodyId * 3 + 1] +
          model.body_inertia[bodyId * 3 + 2];
        approx(actualTrace, expectedTrace, 1e-9, `${fixture.name}/${body.linkId} inertia trace`);
      }

      for (const joint of metadata.joints) {
        const jointId = idOf(model, mujoco.mjtObj.mjOBJ_JOINT, joint.jointName);
        assert.equal(model.jnt_qposadr[jointId], joint.qposIndex, `${joint.jointId} qpos address`);
        assert.equal(model.jnt_dofadr[jointId], joint.dofIndex, `${joint.jointId} dof address`);
        approx(
          (model.jnt_range[jointId * 2] * 180) / Math.PI,
          joint.limitsDeg.minDeg,
          1e-6,
          `${joint.jointId} min limit`,
        );
        approx(
          (model.jnt_range[jointId * 2 + 1] * 180) / Math.PI,
          joint.limitsDeg.maxDeg,
          1e-6,
          `${joint.jointId} max limit`,
        );
        if (joint.actuator) {
          const actuatorId = idOf(model, mujoco.mjtObj.mjOBJ_ACTUATOR, joint.actuator.motorName);
          assert.equal(actuatorId, joint.actuator.actuatorIndex);
          approx(model.actuator_ctrlrange[actuatorId * 2], -joint.actuator.servo.maxTorqueNm, 1e-9);
          approx(model.actuator_ctrlrange[actuatorId * 2 + 1], joint.actuator.servo.maxTorqueNm, 1e-9);
        }
      }

      // Keyframe qpos must be in radians and match metadata.homeQposRad.
      mujoco.mj_resetDataKeyframe(model, data, 0);
      assert.equal(data.qpos.length, metadata.homeQposRad.length);
      for (let index = 0; index < data.qpos.length; index += 1) {
        approx(data.qpos[index], metadata.homeQposRad[index], 1e-9, `${fixture.name} keyframe qpos[${index}]`);
      }
      assert.equal(model.opt.timestep, ROBOTICS_COMPILE_DEFAULTS.timeStepSeconds);
      assert.equal(model.opt.gravity[2], ROBOTICS_COMPILE_DEFAULTS.gravity);

      // Root body is anchored at the world origin.
      const rootBodyId = idOf(model, mujoco.mjtObj.mjOBJ_BODY, metadata.bodies[0].bodyName);
      assert.deepEqual(
        [data.xpos[rootBodyId * 3], data.xpos[rootBodyId * 3 + 1], data.xpos[rootBodyId * 3 + 2]],
        [0, 0, 0],
      );
    } finally {
      dispose();
    }
  }
});

test("headless stepping stays finite, respects limits, and moves under gravity", () => {
  for (const fixture of VALID_ROBOT_FIXTURES) {
    const { compiled, model, data, dispose } = compileModel(fixture);
    try {
      mujoco.mj_resetDataKeyframe(model, data, 0);
      const initialQpos = Array.from(data.qpos as ArrayLike<number>);
      assert.ok(initialQpos.every((value) => Math.abs(value) <= Math.PI * 2 + 1e-6));

      for (let step = 0; step < 800; step += 1) {
        for (let actuator = 0; actuator < model.nu; actuator += 1) data.ctrl[actuator] = 0;
        mujoco.mj_step(model, data);
      }
      assertFiniteModelState(model, data);

      const steppedQpos = Array.from(data.qpos as ArrayLike<number>);
      let maxMovement = 0;
      for (let index = 0; index < steppedQpos.length; index += 1) {
        maxMovement = Math.max(maxMovement, Math.abs(steppedQpos[index] - initialQpos[index]));
        const joint = compiled.metadata.joints.find((candidate) => candidate.qposIndex === index)!;
        const minRad = (joint.limitsDeg.minDeg * Math.PI) / 180;
        const maxRad = (joint.limitsDeg.maxDeg * Math.PI) / 180;
        // MuJoCo joint limits are soft constraints: heavy limbs can compress a
        // limit by about one degree while landing from a full-speed limp drop.
        assert.ok(
          data.qpos[index] >= minRad - 0.03 && data.qpos[index] <= maxRad + 0.03,
          `${fixture.name}/${joint.jointId} left its limits under gravity: ${data.qpos[index]}`,
        );
      }
      assert.ok(maxMovement > 0.02, `${fixture.name} should move under gravity when unpowered; moved ${maxMovement}`);

      // Resetting the keyframe restores the exact home pose.
      mujoco.mj_resetDataKeyframe(model, data, 0);
      for (let index = 0; index < data.qpos.length; index += 1) {
        approx(data.qpos[index], compiled.metadata.homeQposRad[index], 1e-12, "reset home");
      }
    } finally {
      dispose();
    }
  }
});

test("base collision layer stops deeper arm links from passing through the base", () => {
  const { compiled, model, data, dispose } = compileModel(ARM_3DOF);
  try {
    assert.match(compiled.xml, /<exclude body1="link_base" body2="link_turret"\/>/);
    const baseGeomLine = compiled.xml.split("\n").find((line) => line.includes('name="geom_base_'));
    assert.ok(baseGeomLine?.includes(`contype="${ROBOTICS_COMPILE_DEFAULTS.baseContype}" conaffinity="${ROBOTICS_COMPILE_DEFAULTS.baseConaffinity}"`));

    const baseGeomIds = new Set(
      compiled.metadata.bodies
        .find((body) => body.linkId === "base")!
        .geomNames.map((name) => idOf(model, mujoco.mjtObj.mjOBJ_GEOM, name)),
    );
    const shoulder = compiled.metadata.joints.find((joint) => joint.jointId === "shoulder")!;
    const elbow = compiled.metadata.joints.find((joint) => joint.jointId === "elbow")!;

    mujoco.mj_resetDataKeyframe(model, data, 0);
    mujoco.mj_forward(model, data);
    assert.equal(data.ncon, 0, "home pose stays clear of the base and floor");

    data.qpos[shoulder.qposIndex] = (50 * Math.PI) / 180;
    data.qpos[elbow.qposIndex] = (140 * Math.PI) / 180;
    mujoco.mj_forward(model, data);
    assert.ok(data.ncon > 0, "arm folded down through the base must generate contacts");
    let baseContact = false;
    for (let index = 0; index < data.ncon; index += 1) {
      const contact = data.contact.get(index);
      if (!contact) continue;
      if (baseGeomIds.has(contact.geom1) || baseGeomIds.has(contact.geom2)) baseContact = true;
    }
    assert.ok(baseContact, "contact must include a fixed base link geom, not only the floor");
  } finally {
    dispose();
  }
});

test("a positive shoulder torque drives the shoulder joint in the positive axis direction", () => {
  const { compiled, model, data, dispose } = compileModel(ARM_3DOF);
  try {
    mujoco.mj_resetDataKeyframe(model, data, 0);
    const shoulder = compiled.metadata.joints.find((joint) => joint.jointId === "shoulder")!;
    assert.ok(shoulder.actuator);
    const initialQpos = data.qpos[shoulder.qposIndex];
    for (let step = 0; step < 150; step += 1) {
      data.ctrl[shoulder.actuator.actuatorIndex] = 0.5;
      mujoco.mj_step(model, data);
    }
    assert.ok(
      data.qpos[shoulder.qposIndex] > initialQpos + 0.05,
      `expected positive shoulder motion, got ${data.qpos[shoulder.qposIndex]} from ${initialQpos}`,
    );
    assertFiniteModelState(model, data);
  } finally {
    dispose();
  }
});

test("compiler options, servo overrides, static robots, and XML escaping work", () => {
  const arm = cloneRobotFixture(ARM_3DOF);
  arm.name = 'Arm & "Fixture" <v1>';
  arm.joints[0].actuator!.servoModel = "generic";
  arm.joints[1].actuator!.maxTorqueNm = 1.4;
  arm.joints[1].actuator!.maxSpeedDegPerSec = 240;
  delete arm.joints[1].damping;
  const compiled = compileRobotToMjcf(arm, {
    timeStepSeconds: 0.002,
    gravity: -3.71,
    includeFloor: false,
    defaultDamping: 0.05,
  });
  assert.ok(compiled.xml.includes('model="Arm &amp; &quot;Fixture&quot; &lt;v1&gt;"'));
  assert.equal(compiled.metadata.timeStepSeconds, 0.002);
  assert.equal(compiled.metadata.gravity, -3.71);
  assert.equal(compiled.metadata.floorGeomName, null);
  assert.equal(compiled.xml.includes('name="floor"'), false);
  const waist = compiled.metadata.joints.find((joint) => joint.jointId === "waist")!;
  assert.equal(waist.actuator!.servo.id, "generic");
  assert.equal(waist.actuator!.servo.maxTorqueNm, 1.5);
  const shoulder = compiled.metadata.joints.find((joint) => joint.jointId === "shoulder")!;
  assert.equal(shoulder.actuator!.servo.maxTorqueNm, 1.4);
  assert.equal(shoulder.actuator!.servo.noLoadSpeedDegPerSec, 240);
  assert.equal(shoulder.damping, 0.05);

  const optionModel = mujoco.MjModel.from_xml_string(compiled.xml);
  try {
    assert.equal(optionModel.opt.timestep, 0.002);
    approx(optionModel.opt.gravity[2], -3.71, 1e-9);
  } finally {
    optionModel.delete();
  }

  const staticRobot: RoboticsProject = {
    schemaVersion: ROBOTICS_SCHEMA_VERSION,
    name: "Static plate",
    links: [{ id: "base", name: "Base", parts: [{ kind: "plate", size: [0.1, 0.1, 0.02], origin: [0, 0, 0.01] }] }],
    joints: [],
  };
  const staticCompiled = compileRobotToMjcf(staticRobot);
  assert.equal(staticCompiled.metadata.joints.length, 0);
  assert.equal(staticCompiled.metadata.keyframeName, null);
  assert.equal(staticCompiled.xml.includes("<actuator>"), false);
  assert.equal(staticCompiled.xml.includes("<keyframe>"), false);
  const staticModel = mujoco.MjModel.from_xml_string(staticCompiled.xml);
  const staticData = new mujoco.MjData(staticModel);
  try {
    assert.equal(staticModel.nq, 0);
    assert.equal(staticModel.nbody, 2);
    for (let step = 0; step < 100; step += 1) mujoco.mj_step(staticModel, staticData);
    assertFiniteModelState(staticModel, staticData);
  } finally {
    staticData.delete();
    staticModel.delete();
  }
});

test("invalid robots and invalid compiler options are rejected", () => {
  const floating = cloneRobotFixture(PAN_TILT_2DOF);
  floating.links[0].parts = floating.links[0].parts.map((part) => ({
    ...part,
    origin: [part.origin?.[0] ?? 0, part.origin?.[1] ?? 0, (part.origin?.[2] ?? 0) + 0.2],
  }));
  assert.throws(() => compileRobotToMjcf(floating), RoboticsValidationError);
  assert.throws(() => compileRobotToMjcf(PAN_TILT_2DOF, { timeStepSeconds: 0 }), /timeStepSeconds/);
  assert.throws(() => compileRobotToMjcf(PAN_TILT_2DOF, { gravity: Number.NaN }), /gravity/);
  assert.throws(() => compileRobotToMjcf(PAN_TILT_2DOF, { defaultDamping: -1 }), /defaultDamping/);
});
