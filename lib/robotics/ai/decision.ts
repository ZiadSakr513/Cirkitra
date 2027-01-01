import type { CircuitProject } from "../../circuit/types.ts";
import { isServoComponentType, isStepperComponentType } from "../bindings.ts";
import { requestsForwardLocomotion } from "../quadruped-gait.ts";
import {
  safeParseRoboticsProject,
  type RoboticsProject,
} from "../schema.ts";
import type { ServoModelId } from "../servos.ts";

export type GripperRequirement = "required" | "forbidden" | "optional";

export interface RobotServoComponent {
  componentId: string;
  label: string;
  type: string;
  servoModel: ServoModelId;
}

export interface RobotMotorComponent {
  componentId: string;
  label: string;
  type: string;
}

export interface RobotStepperComponent {
  componentId: string;
  label: string;
  type: string;
}

export interface RoboticsStageDecisionInput {
  prompt: string;
  mode: "create" | "edit";
  circuitProject: CircuitProject;
  currentProject?: unknown;
}

export type RoboticsStageAction = "generate" | "edit" | "keep" | "remove" | "skip";

export interface RoboticsStageDecision {
  action: RoboticsStageAction;
  reason:
    | "new-robot"
    | "not-robot-request"
    | "no-servos"
    | "explicit-robot-edit"
    | "explicit-robot-edit-no-previous"
    | "invalid-previous-robot"
    | "binding-changed"
    | "unrelated-edit"
    | "robot-request-on-edit"
    | "existing-robot-kept";
  warning?: string;
  previousRobot?: RoboticsProject;
  gripperRequirement: GripperRequirement;
  servoComponents: RobotServoComponent[];
  /** Circuit DC motor components available for wheel/drivetrain joint bindings. */
  motorComponents: RobotMotorComponent[];
  /** Circuit stepper motors available for step-driven joint bindings. */
  stepperComponents: RobotStepperComponent[];
}

const ARM_LIKE_PATTERN = /\b(?:robot(?:ic)?\s+arm|manipulator|servo\s+arm|arm\s+robot|\d+\s*[- ]?(?:dof|axis)\s+arm)\b/i;
const ROBOT_INTENT_PATTERN = /\b(?:robots?|robotic|robotics|robot(?:ic)?\s+arm|manipulator|pan[\s-]?tilt|servo\s+arm|gripper|claw|quadruped|hexapod|humanoid|rover|end[\s-]?effector|mechanical\s+(?:arm|mechanism|model)|mechanism)\b/i;
const GRIPPER_NOUN = "(?:gripper|claw|end[\\s-]?effector|jaws?)";

export function robotServoModelForType(type: string): ServoModelId {
  if (type === "sg90-servo") return "sg90";
  if (type === "mg996r-servo") return "mg996r";
  return "generic";
}

export function listCircuitServoComponents(project: CircuitProject | null | undefined): RobotServoComponent[] {
  if (!project || !Array.isArray(project.components)) return [];
  return project.components
    .filter((component) => isServoComponentType(component.type))
    .map((component) => ({
      componentId: component.id,
      label: component.label,
      type: component.type,
      servoModel: robotServoModelForType(component.type),
    }));
}

export function listCircuitMotorComponents(project: CircuitProject | null | undefined): RobotMotorComponent[] {
  if (!project || !Array.isArray(project.components)) return [];
  return project.components
    .filter((component) => component.type === "dc-motor")
    .map((component) => ({
      componentId: component.id,
      label: component.label,
      type: component.type,
    }));
}

export function listCircuitStepperComponents(project: CircuitProject | null | undefined): RobotStepperComponent[] {
  if (!project || !Array.isArray(project.components)) return [];
  return project.components
    .filter((component) => isStepperComponentType(component.type))
    .map((component) => ({
      componentId: component.id,
      label: component.label,
      type: component.type,
    }));
}

export function isRobotOrMechanismPrompt(prompt: string): boolean {
  return ROBOT_INTENT_PATTERN.test(prompt);
}

export function isArmLikeRobotPrompt(prompt: string): boolean {
  if (ARM_LIKE_PATTERN.test(prompt)) return true;
  return /\b(?:robot|robotic|manipulator|servo\s+arm)\b/i.test(prompt) && /\b(?:arm|wrist|elbow|shoulder|manipulator)\b/i.test(prompt);
}

export function explicitlyExcludesGripper(prompt: string): boolean {
  return new RegExp(
    `\\b(?:no|without|never|exclude|omit|skip|remove|delete|drop|detach|do\\s+not|does\\s+not|don't|dont|doesn't)\\b[\\s\\S]{0,32}\\b${GRIPPER_NOUN}\\b`,
    "i",
  ).test(prompt);
}

export function explicitlyRequestsGripper(prompt: string): boolean {
  if (explicitlyExcludesGripper(prompt)) return false;
  return new RegExp(
    `\\b(?:with|add|include|attach|using|has|have|equipped\\s+with)\\b[\\s\\S]{0,48}\\b${GRIPPER_NOUN}\\b|\\b${GRIPPER_NOUN}\\b`,
    "i",
  ).test(prompt);
}

/** Default gripper rule: arm-like robots include a gripper unless explicitly excluded. */
export function gripperRequirementForPrompt(prompt: string): GripperRequirement {
  if (explicitlyExcludesGripper(prompt)) return "forbidden";
  if (isArmLikeRobotPrompt(prompt) || explicitlyRequestsGripper(prompt)) return "required";
  return "optional";
}

const EDIT_VERB = "(?:add|remove|delete|replace|change|modify|redesign|rebuild|regenerate|rework|convert|extend|shorten|lengthen|resize|enlarge|shrink|make|adjust|update|improv\\w*|upgrade|downgrade|move|give)";
const ARM_OR_MECHANISM = "(?:robot(?:ic)?\\s+arm|manipulator|pan[\\s-]?tilt|3d\\s+(?:robot|model)|robot\\s+model|mechanism|servo\\s+arm|\\barm\\b|\\brobot\\b)";
const ROBOT_STRUCTURE = "(?:gripper|claw|end[\\s-]?effector|wrist|forearm|upper\\s+arm|shoulder|elbow|waist|turret|base|tower|joint|link|robot\\s+arm|manipulator|pan[\\s-]?tilt)";
const GEOMETRY_CHANGE = "(?:longer|shorter|taller|wider|heavier|lighter|bigger|smaller|stronger|weaker|thicker|thinner|larger|slimmer|sturdier)";

/** True when the request changes the robot's mechanics/configuration rather than just circuit wiring. */
export function explicitlyRequestsRobotEdit(prompt: string): boolean {
  if (requestsForwardLocomotion(prompt)) return true;
  if (explicitlyExcludesGripper(prompt) || explicitlyRequestsGripper(prompt)) return true;
  if (/\b(?:dof|degrees?\s+of\s+freedom)\b/i.test(prompt)) return true;
  if (new RegExp(`\\b(?:${ARM_OR_MECHANISM})\\b[^.]{0,90}\\b(?:${GEOMETRY_CHANGE})\\b`, "i").test(prompt)) return true;
  if (new RegExp(`\\b(?:${GEOMETRY_CHANGE})\\b[^.]{0,60}\\b(?:${ROBOT_STRUCTURE})\\b`, "i").test(prompt)) return true;
  // Pure control/circuit additions (for example adding a potentiometer for the
  // shoulder) must keep the existing robot instead of regenerating it.
  const circuitControlEdit = /\b(?:add|attach|connect|wire|include)\b[^.]{0,48}\b(?:potentiometer|pot|knob|led|button|sensor|display|resistor|buzzer|wire)\b/i.test(prompt);
  const redesign = new RegExp(`\\b(?:redesign|rebuild|regenerate|remodel|rework|reshape)\\b[^.]{0,60}\\b(?:${ARM_OR_MECHANISM}|${ROBOT_STRUCTURE})\\b|\\b(?:redesign|rebuild|regenerate)\\b[^.]{0,40}\\b(?:robot|arm|mechanism|model)\\b`, "i").test(prompt);
  if (redesign) return true;
  if (circuitControlEdit && !/\b(?:gripper|claw|3d|model|dof)\b/i.test(prompt)) return false;
  return new RegExp(`\\b(?:${EDIT_VERB})\\b[^.]{0,80}\\b(?:${ARM_OR_MECHANISM})\\b`, "i").test(prompt)
    || new RegExp(`\\b(?:${EDIT_VERB})\\b[^.]{0,55}\\b(?:${ROBOT_STRUCTURE})\\b`, "i").test(prompt);
}

/** True when an existing robot's actuators still match the circuit's servo and DC motor components. */
export function robotBindingsCompatible(robot: RoboticsProject, project: CircuitProject): boolean {
  const servos = listCircuitServoComponents(project);
  const motors = listCircuitMotorComponents(project);
  const steppers = listCircuitStepperComponents(project);
  if (servos.length === 0 && motors.length === 0 && steppers.length === 0) return false;
  const servoById = new Map(servos.map((servo) => [servo.componentId, servo]));
  const motorById = new Map(motors.map((motor) => [motor.componentId, motor]));
  const stepperById = new Map(steppers.map((stepper) => [stepper.componentId, stepper]));
  const boundServos = new Set<string>();
  const boundMotors = new Set<string>();
  const boundSteppers = new Set<string>();
  for (const joint of robot.joints) {
    const actuator = joint.actuator;
    if (!actuator) continue; // passive joint inside a closed loop
    if ((actuator.drive ?? "servo") === "dcMotor") {
      if (!motorById.has(actuator.componentId) || boundMotors.has(actuator.componentId)) return false;
      boundMotors.add(actuator.componentId);
      continue;
    }
    if (actuator.drive === "stepper") {
      if (!stepperById.has(actuator.componentId) || boundSteppers.has(actuator.componentId)) return false;
      boundSteppers.add(actuator.componentId);
      continue;
    }
    const servo = servoById.get(actuator.componentId);
    if (!servo || boundServos.has(actuator.componentId)) return false;
    if ((actuator.servoModel ?? "generic") !== servo.servoModel) return false;
    boundServos.add(actuator.componentId);
  }
  for (const link of robot.links) {
    for (const part of link.parts) {
      if (part.kind !== "gripper" || !part.actuator) continue;
      const servo = servoById.get(part.actuator.componentId);
      if (!servo || boundServos.has(part.actuator.componentId)) return false;
      if ((part.actuator.servoModel ?? "generic") !== servo.servoModel) return false;
      boundServos.add(part.actuator.componentId);
    }
  }
  // Every supplied servo must be bound; extra DC motors may exist on the circuit
  // (for example a pump or fan) without invalidating the robot drivetrain.
  return boundServos.size === servos.length;
}

function existingRobotics(currentProject: unknown): unknown {
  if (typeof currentProject !== "object" || currentProject === null || Array.isArray(currentProject)) return undefined;
  return (currentProject as { robotics?: unknown }).robotics;
}

/**
 * Decide whether the robot stage runs, edits, keeps, or removes the 3D model
 * for a generation request. Pure and deterministic.
 */
export function decideRoboticsStage(input: RoboticsStageDecisionInput): RoboticsStageDecision {
  const servoComponents = listCircuitServoComponents(input.circuitProject);
  const motorComponents = listCircuitMotorComponents(input.circuitProject);
  const stepperComponents = listCircuitStepperComponents(input.circuitProject);
  const gripperRequirement = gripperRequirementForPrompt(input.prompt);
  const robotPrompt = isRobotOrMechanismPrompt(input.prompt);
  const rawPrevious = input.mode === "edit" ? existingRobotics(input.currentProject) : undefined;
  const parsedPrevious = rawPrevious === undefined ? null : safeParseRoboticsProject(rawPrevious);
  const previousRobot = parsedPrevious?.success ? parsedPrevious.data : undefined;
  const hadPreviousRobot = rawPrevious !== undefined && rawPrevious !== null;
  const base = { gripperRequirement, servoComponents, motorComponents, stepperComponents };

  if (servoComponents.length === 0 && motorComponents.length === 0 && stepperComponents.length === 0) {
    if (hadPreviousRobot) {
      return {
        action: "remove",
        reason: "no-servos",
        warning: "No servo components remain in the edited circuit, so the 3D robot model was removed.",
        ...base,
      };
    }
    if (robotPrompt) {
      return {
        action: "skip",
        reason: "no-servos",
        warning: "No servo components are in the generated circuit, so no 3D robot model was generated. Add at least one servo component to generate a robot.",
        ...base,
      };
    }
    return { action: "skip", reason: "not-robot-request", ...base };
  }

  if (input.mode === "create") {
    if (!robotPrompt) {
      return { action: "skip", reason: "not-robot-request", ...base };
    }
    return { action: "generate", reason: "new-robot", ...base };
  }

  // Edit mode.
  if (explicitlyRequestsRobotEdit(input.prompt)) {
    return previousRobot
      ? {
        action: "edit",
        reason: "explicit-robot-edit",
        previousRobot,
        ...base,
      }
      : {
        action: "generate",
        reason: "explicit-robot-edit-no-previous",
        ...base,
      };
  }
  if (hadPreviousRobot) {
    if (!previousRobot) {
      return {
        action: "generate",
        reason: "invalid-previous-robot",
        ...base,
      };
    }
    if (!robotBindingsCompatible(previousRobot, input.circuitProject)) {
      return {
        action: "edit",
        reason: "binding-changed",
        previousRobot,
        ...base,
      };
    }
    return {
      action: "keep",
      reason: "unrelated-edit",
      previousRobot,
      ...base,
    };
  }
  if (robotPrompt) {
    return { action: "generate", reason: "robot-request-on-edit", ...base };
  }
  return { action: "skip", reason: "not-robot-request", ...base };
}
