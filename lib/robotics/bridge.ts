import { getActiveBoard } from "../circuit/board-programs.ts";
import { resolveBoardPin } from "../circuit/boards.ts";
import { SCHEMATIC_SERVO_SPEED_DEGREES_PER_SECOND } from "../circuit/servo-motion.ts";
import type { CircuitProject } from "../circuit/types.ts";
import { resolveComponentBoardPinEndpoints } from "../simulator/circuit-state.ts";
import type { SimulatedComponentState, SimulatorSnapshot, SimulatorStatus } from "../simulator/types.ts";
import { clampJointAngle } from "./kinematics.ts";
import type { RoboticsProject, RobotJoint } from "./schema.ts";

export const SERVO_COMPONENT_TYPES = ["servo", "sg90-servo", "mg996r-servo"] as const;

export type JointCommandReason =
  | "unbound"
  | "component-missing"
  | "not-servo"
  | "servo-not-wired"
  | "servo-not-attached"
  | "unpowered";

export interface JointCommand {
  jointId: string;
  /** True only when a powered, wired, attached servo is providing an angle. */
  active: boolean;
  /** Mapped and clamped joint angle when active. */
  targetDeg?: number;
  reason?: JointCommandReason;
}

const MAX_JOINT_STEP_SECONDS = 0.05;

/**
 * Resolve each robot joint's commanded angle from the current simulator
 * snapshot. Mirrors the 2D schematic servo lookup (studio.tsx) so the 2D horn
 * and the 3D joint always agree on which wired servo drives a component.
 */
export function resolveJointCommands(
  project: CircuitProject,
  robotics: RoboticsProject,
  snapshot: SimulatorSnapshot,
): JointCommand[] {
  const activeBoard = getActiveBoard(project);
  const componentById = new Map(project.components.map((component) => [component.id, component]));

  return robotics.joints.map((joint) => {
    const actuator = joint.actuator;
    if (!actuator) return { jointId: joint.id, active: false, reason: "unbound" };

    const component = componentById.get(actuator.componentId);
    if (!component) return { jointId: joint.id, active: false, reason: "component-missing" };
    if (!(SERVO_COMPONENT_TYPES as readonly string[]).includes(component.type)) {
      return { jointId: joint.id, active: false, reason: "not-servo" };
    }

    const endpoints = resolveComponentBoardPinEndpoints(project, component.id, "SIG");
    if (!endpoints.length) return { jointId: joint.id, active: false, reason: "servo-not-wired" };

    const servoState = snapshot.servos.find((servo) =>
      servo.attached
      && endpoints.some((pin) =>
        pin.boardId === (servo.boardId ?? project.board)
        && pin.componentId === (servo.boardComponentId ?? activeBoard?.id)
        && resolveBoardPin(pin.boardId, pin.pin) === servo.pin));
    if (!servoState) return { jointId: joint.id, active: false, reason: "servo-not-attached" };

    // Actuator runtimes report powered state for modeled servo variants. A
    // plain `servo` component has no electrical state entry in the solver, so
    // absence of an entry is not treated as unpowered (only `powered: false`).
    const electricalState: SimulatedComponentState | undefined = snapshot.componentStates[component.id];
    if (electricalState && electricalState.powered === false) {
      return { jointId: joint.id, active: false, reason: "unpowered" };
    }

    const targetDeg = clampJointAngle(
      joint,
      actuator.offsetDeg + actuator.direction * servoState.angle,
    );
    return { jointId: joint.id, active: true, targetDeg };
  });
}

function advanceJointAngle(
  current: number,
  target: number,
  elapsedSeconds: number,
  playbackSpeed: number,
  maxSpeedDegPerSec: number,
): number {
  const elapsed = Number.isFinite(elapsedSeconds) ? Math.max(0, Math.min(MAX_JOINT_STEP_SECONDS, elapsedSeconds)) : 0;
  const speed = Number.isFinite(playbackSpeed) ? Math.max(0, playbackSpeed) : 1;
  const rate = Number.isFinite(maxSpeedDegPerSec) ? Math.max(0, maxSpeedDegPerSec) : SCHEMATIC_SERVO_SPEED_DEGREES_PER_SECOND;
  const maxStep = elapsed * speed * rate;
  const difference = target - current;
  if (difference === 0 || maxStep === 0) return current;
  if (Math.abs(difference) <= maxStep) return target;
  return current + Math.sign(difference) * maxStep;
}

export interface StepJointAnglesInput {
  previous: Readonly<Record<string, number>>;
  commands: readonly JointCommand[];
  model: RoboticsProject;
  elapsedSeconds: number;
  playbackSpeed?: number;
  status: SimulatorStatus;
  maxSpeedDegPerSec?: number;
}

/**
 * Advance smoothed display angles with the same lifecycle as the 2D servo horn:
 * idle snaps to home, running eases toward the active target, and paused /
 * error / completed / no-command states hold the current angle.
 */
export function stepJointAngles(input: StepJointAnglesInput): Record<string, number> {
  const commandByJoint = new Map(input.commands.map((command) => [command.jointId, command]));
  const playbackSpeed = input.playbackSpeed ?? 1;
  const maxSpeed = input.maxSpeedDegPerSec ?? SCHEMATIC_SERVO_SPEED_DEGREES_PER_SECOND;
  const result: Record<string, number> = {};

  for (const joint of input.model.joints) {
    const home = clampJointAngle(joint, joint.homeDeg);
    const previousValue = input.previous[joint.id];
    const current = clampJointAngle(joint, Number.isFinite(previousValue) ? previousValue : home);

    if (input.status === "idle") {
      result[joint.id] = home;
      continue;
    }

    const command = commandByJoint.get(joint.id);
    if (input.status === "running" && command?.active && command.targetDeg !== undefined) {
      const target = clampJointAngle(joint, command.targetDeg);
      result[joint.id] = advanceJointAngle(current, target, input.elapsedSeconds, playbackSpeed, maxSpeed);
    } else {
      result[joint.id] = current;
    }
  }
  return result;
}

/** Home angles for every joint in the model. */
export function homeJointAngles(model: RoboticsProject): Record<string, number> {
  return Object.fromEntries(model.joints.map((joint) => [joint.id, clampJointAngle(joint, joint.homeDeg)]));
}

/** Clamp an arbitrary angle map for a joint (helper for tests and UI). */
export function jointTargetAngle(joint: RobotJoint, servoAngleDeg: number): number {
  const actuator = joint.actuator;
  if (!actuator) return clampJointAngle(joint, joint.homeDeg);
  return clampJointAngle(joint, actuator.offsetDeg + actuator.direction * servoAngleDeg);
}
