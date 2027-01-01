import assert from "node:assert/strict";
import test from "node:test";

import type { CircuitProject } from "../../circuit/types.ts";
import { createDefaultBlinkProject } from "../../circuit/default-project.ts";
import { createRoboticsArmDemoProject } from "../demo-project.ts";
import { ARM_3DOF, QUADRUPED_8DOF, ROVER_2WD } from "../fixtures.ts";
import { buildRobotOutputSchema } from "./design.ts";
import {
  decideRoboticsStage,
  explicitlyExcludesGripper,
  explicitlyRequestsGripper,
  explicitlyRequestsRobotEdit,
  gripperRequirementForPrompt,
  isArmLikeRobotPrompt,
  isRobotOrMechanismPrompt,
  listCircuitMotorComponents,
  listCircuitServoComponents,
  robotBindingsCompatible,
  robotServoModelForType,
} from "./decision.ts";

function armCircuitWithoutRobot(): CircuitProject {
  const project = createRoboticsArmDemoProject();
  delete project.robotics;
  return project;
}

function currentProjectWithRobot(project: CircuitProject): CircuitProject {
  return { ...project, robotics: structuredClone(ARM_3DOF) };
}

test("servo component types map to robot servo models and list only circuit servos", () => {
  assert.equal(robotServoModelForType("sg90-servo"), "sg90");
  assert.equal(robotServoModelForType("mg996r-servo"), "mg996r");
  assert.equal(robotServoModelForType("servo"), "generic");
  assert.equal(robotServoModelForType("potentiometer"), "generic");

  const servos = listCircuitServoComponents(createRoboticsArmDemoProject());
  assert.deepEqual(servos, [
    { componentId: "servo_waist", label: "Waist servo", type: "sg90-servo", servoModel: "sg90" },
    { componentId: "servo_shoulder", label: "Shoulder servo", type: "mg996r-servo", servoModel: "mg996r" },
    { componentId: "servo_elbow", label: "Elbow servo", type: "mg996r-servo", servoModel: "mg996r" },
  ]);
  assert.deepEqual(listCircuitServoComponents(createDefaultBlinkProject()), []);
  assert.deepEqual(listCircuitServoComponents(null), []);
});

test("robot prompts detect arms, pan-tilt mounts, grippers, and mechanisms without matching unrelated circuits", () => {
  for (const prompt of [
    "Create a new 3-DOF robot arm with 3 servos.",
    "Build a 2-DOF pan-tilt mount with two servos.",
    "Create a 4-DOF robot arm with 4 servos and a gripper.",
    "Build a mechanical arm mechanism.",
    "Design a quadruped robot.",
  ]) {
    assert.equal(isRobotOrMechanismPrompt(prompt), true, prompt);
  }
  for (const prompt of [
    "Blink an LED every second.",
    "Read a temperature sensor and show it on an LCD.",
    "Sweep a servo back and forth.",
  ]) {
    assert.equal(isRobotOrMechanismPrompt(prompt), false, prompt);
  }
});

test("gripper rule defaults to required for arm-like robots and honors explicit exclusions", () => {
  assert.equal(gripperRequirementForPrompt("Create a 3-DOF robot arm"), "required");
  assert.equal(gripperRequirementForPrompt("Create a 4-DOF robot arm with a gripper"), "required");
  assert.equal(gripperRequirementForPrompt("Build a robotic manipulator"), "required");
  assert.equal(gripperRequirementForPrompt("Build a pan-tilt mount"), "optional");
  assert.equal(gripperRequirementForPrompt("Build a pan-tilt mount with a claw"), "required");
  assert.equal(gripperRequirementForPrompt("Create a 3-DOF robot arm with no gripper"), "forbidden");
  assert.equal(gripperRequirementForPrompt("Create a 3-DOF robot arm without a claw"), "forbidden");
  assert.equal(gripperRequirementForPrompt("Do not include a gripper on the arm"), "forbidden");
  assert.equal(gripperRequirementForPrompt("Remove the gripper from the robot arm"), "forbidden");
  assert.equal(isArmLikeRobotPrompt("Create a 3-DOF robot arm"), true);
  assert.equal(isArmLikeRobotPrompt("Build a pan-tilt mount"), false);
  assert.equal(explicitlyExcludesGripper("a robot arm without a gripper"), true);
  assert.equal(explicitlyExcludesGripper("a robot arm with a gripper"), false);
  assert.equal(explicitlyRequestsGripper("add a gripper to the end effector"), true);
  assert.equal(explicitlyRequestsGripper("remove the gripper"), false);
});

test("create decisions generate only for robot prompts with servos and warn when servos are missing", () => {
  const armCircuit = armCircuitWithoutRobot();
  const blink = createDefaultBlinkProject();

  const generated = decideRoboticsStage({ prompt: "Create a 3-DOF robot arm", mode: "create", circuitProject: armCircuit });
  assert.equal(generated.action, "generate");
  assert.equal(generated.reason, "new-robot");
  assert.equal(generated.gripperRequirement, "required");
  assert.equal(generated.servoComponents.length, 3);

  const skipped = decideRoboticsStage({ prompt: "Blink an LED", mode: "create", circuitProject: armCircuit });
  assert.equal(skipped.action, "skip");
  assert.equal(skipped.reason, "not-robot-request");
  assert.equal(skipped.warning, undefined);

  const noServos = decideRoboticsStage({ prompt: "Create a 3-DOF robot arm", mode: "create", circuitProject: blink });
  assert.equal(noServos.action, "skip");
  assert.equal(noServos.reason, "no-servos");
  assert.match(noServos.warning ?? "", /No servo components are in the generated circuit/i);

  const silentNoServos = decideRoboticsStage({ prompt: "Blink an LED", mode: "create", circuitProject: blink });
  assert.equal(silentNoServos.action, "skip");
  assert.equal(silentNoServos.reason, "not-robot-request");
  assert.equal(silentNoServos.warning, undefined);
});

test("DC-motor-only rover circuits generate robots and expose dc-motor actuator IDs", () => {
  const roverCircuit = {
    id: "rover",
    name: "Rover",
    board: "arduino-uno",
    components: [
      { id: "uno", type: "arduino-uno", label: "Arduino Uno", x: 0, y: 0 },
      { id: "driver", type: "l298", label: "L298N", x: 100, y: 0 },
      { id: "left_motor", type: "dc-motor", label: "Left motor", x: 200, y: 0 },
      { id: "right_motor", type: "dc-motor", label: "Right motor", x: 200, y: 100 },
    ],
    connections: [],
    code: "",
  } as unknown as CircuitProject;
  assert.deepEqual(listCircuitMotorComponents(roverCircuit).map((motor) => motor.componentId), ["left_motor", "right_motor"]);
  assert.deepEqual(listCircuitServoComponents(roverCircuit), []);

  const decision = decideRoboticsStage({ prompt: "Create a 2WD rover with two DC motors.", mode: "create", circuitProject: roverCircuit });
  assert.equal(decision.action, "generate");
  assert.equal(decision.reason, "new-robot");
  assert.equal(decision.motorComponents.length, 2);
  assert.equal(decision.servoComponents.length, 0);
  assert.equal(robotBindingsCompatible(ROVER_2WD, roverCircuit), true);
  assert.equal(robotBindingsCompatible(ARM_3DOF, roverCircuit), false);

  const schema = buildRobotOutputSchema([], decision.motorComponents) as {
    properties: {
      robot: { properties: { joints: { items: { properties: { actuator: { properties: { componentId: { enum: string[] } } } } } } } };
    };
  };
  assert.deepEqual(
    schema.properties.robot.properties.joints.items.properties.actuator.properties.componentId.enum,
    ["left_motor", "right_motor"],
  );
});

test("forward-walk commands edit the existing quadruped robot", () => {
  const circuit = armCircuitWithoutRobot();
  const currentProject = { ...circuit, robotics: structuredClone(QUADRUPED_8DOF) };
  for (const prompt of ["make the robot move forward", "walk forward", "make it walk forward", "make the quadruped walk"]) {
    assert.equal(explicitlyRequestsRobotEdit(prompt), true, prompt);
    const decision = decideRoboticsStage({ prompt, mode: "edit", circuitProject: circuit, currentProject });
    assert.equal(decision.action, "edit", prompt);
    assert.equal(decision.reason, "explicit-robot-edit", prompt);
    assert.deepEqual(decision.previousRobot, QUADRUPED_8DOF, prompt);
  }
});

test("unrelated edits keep the previous robot and control-only edits do not trigger regeneration", () => {
  const circuit = armCircuitWithoutRobot();
  const currentProject = currentProjectWithRobot(circuit);
  for (const prompt of [
    "Rename the elbow pot label to Elbow control",
    "Add an LED on pin 13",
    "Add a potentiometer for the shoulder",
    "Change the blink interval to 250 ms",
  ]) {
    assert.equal(explicitlyRequestsRobotEdit(prompt), false, prompt);
    const decision = decideRoboticsStage({ prompt, mode: "edit", circuitProject: circuit, currentProject });
    assert.equal(decision.action, "keep", prompt);
    assert.equal(decision.reason, "unrelated-edit", prompt);
    assert.deepEqual(decision.previousRobot, ARM_3DOF, prompt);
    assert.equal(decision.warning, undefined, prompt);
  }
});

test("broken servo bindings trigger robot repair or regeneration", () => {
  const circuit = armCircuitWithoutRobot();
  const currentProject = currentProjectWithRobot(circuit);

  const renamedAndRemoved = structuredClone(circuit);
  renamedAndRemoved.components.find((component) => component.id === "servo_elbow")!.id = "servo_forearm";
  const bindingChanged = decideRoboticsStage({
    prompt: "Tidy the wiring layout",
    mode: "edit",
    circuitProject: renamedAndRemoved,
    currentProject,
  });
  assert.equal(bindingChanged.action, "edit");
  assert.equal(bindingChanged.reason, "binding-changed");
  assert.deepEqual(bindingChanged.previousRobot, ARM_3DOF);

  const modelChanged = structuredClone(circuit);
  modelChanged.components.find((component) => component.id === "servo_waist")!.type = "mg996r-servo";
  const modelDecision = decideRoboticsStage({
    prompt: "Tidy the wiring layout",
    mode: "edit",
    circuitProject: modelChanged,
    currentProject,
  });
  assert.equal(modelDecision.action, "edit");
  assert.equal(modelDecision.reason, "binding-changed");
});

test("removing the last servo removes the robot with a clear warning", () => {
  const blink = createDefaultBlinkProject();
  const currentProject = currentProjectWithRobot(createRoboticsArmDemoProject());
  const decision = decideRoboticsStage({
    prompt: "Remove all servos from the circuit",
    mode: "edit",
    circuitProject: blink,
    currentProject,
  });
  assert.equal(decision.action, "remove");
  assert.equal(decision.reason, "no-servos");
  assert.match(decision.warning ?? "", /3D robot model was removed/i);
  assert.equal(decision.previousRobot, undefined);

  const armEdit = decideRoboticsStage({
    prompt: "Edit the circuit",
    mode: "edit",
    circuitProject: blink,
    currentProject: { ...currentProject, robotics: undefined },
  });
  assert.equal(armEdit.action, "skip");
  assert.equal(armEdit.reason, "not-robot-request");
});

test("explicit robot edits use the previous robot as edit context or generate when none exists", () => {
  const circuit = armCircuitWithoutRobot();
  const currentProject = currentProjectWithRobot(circuit);
  for (const prompt of [
    "Make the arm longer",
    "Redesign the robot arm with a smaller gripper",
    "Remove the gripper from the robot arm",
    "Give the arm 4 degrees of freedom",
    "Make the shoulder joint stronger",
  ]) {
    assert.equal(explicitlyRequestsRobotEdit(prompt), true, prompt);
    const decision = decideRoboticsStage({ prompt, mode: "edit", circuitProject: circuit, currentProject });
    assert.equal(decision.action, "edit", prompt);
    assert.equal(decision.reason, "explicit-robot-edit", prompt);
    assert.deepEqual(decision.previousRobot, ARM_3DOF, prompt);
  }

  const editWithoutPrevious = decideRoboticsStage({
    prompt: "Make the arm longer",
    mode: "edit",
    circuitProject: circuit,
  });
  assert.equal(editWithoutPrevious.action, "generate");
  assert.equal(editWithoutPrevious.reason, "explicit-robot-edit-no-previous");

  const robotOnEdit = decideRoboticsStage({
    prompt: "Create a robot arm for this circuit",
    mode: "edit",
    circuitProject: circuit,
  });
  assert.equal(robotOnEdit.action, "generate");
  assert.equal(robotOnEdit.reason, "robot-request-on-edit");

  const plainEdit = decideRoboticsStage({
    prompt: "Tidy the wiring layout",
    mode: "edit",
    circuitProject: circuit,
  });
  assert.equal(plainEdit.action, "skip");
  assert.equal(plainEdit.reason, "not-robot-request");
});

test("invalid previous robot data triggers regeneration instead of keeping broken physics", () => {
  const circuit = armCircuitWithoutRobot();
  const decision = decideRoboticsStage({
    prompt: "Tidy the wiring layout",
    mode: "edit",
    circuitProject: circuit,
    currentProject: { ...circuit, robotics: { schemaVersion: 1, name: "Broken", links: [], joints: [] } },
  });
  assert.equal(decision.action, "generate");
  assert.equal(decision.reason, "invalid-previous-robot");
  assert.equal(decision.previousRobot, undefined);
});

test("robotBindingsCompatible verifies distinct bound servo components, models, and joint counts", () => {
  const circuit = armCircuitWithoutRobot();
  assert.equal(robotBindingsCompatible(ARM_3DOF, circuit), true);

  const wrongModel = structuredClone(ARM_3DOF);
  wrongModel.joints[0]!.actuator!.servoModel = "mg996r";
  assert.equal(robotBindingsCompatible(wrongModel, circuit), false);

  const missingActuator = structuredClone(ARM_3DOF);
  delete missingActuator.joints[1]!.actuator;
  assert.equal(robotBindingsCompatible(missingActuator, circuit), false);

  const duplicateServo = structuredClone(ARM_3DOF);
  duplicateServo.joints[1]!.actuator!.componentId = duplicateServo.joints[0]!.actuator!.componentId;
  duplicateServo.joints[1]!.actuator!.servoModel = duplicateServo.joints[0]!.actuator!.servoModel;
  assert.equal(robotBindingsCompatible(duplicateServo, circuit), false);

  const extraJoint = structuredClone(ARM_3DOF);
  extraJoint.joints.push(structuredClone(extraJoint.joints[0]!));
  assert.equal(robotBindingsCompatible(extraJoint, circuit), false);

  const fewerServos = structuredClone(circuit);
  fewerServos.components = fewerServos.components.filter((component) => component.id !== "servo_elbow");
  assert.equal(robotBindingsCompatible(ARM_3DOF, fewerServos), false);
  assert.equal(robotBindingsCompatible(ARM_3DOF, createDefaultBlinkProject()), false);
});
