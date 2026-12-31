import { getBoardProfile, resolveBoardPin } from "../circuit/boards.ts";
import { getComponentDefinition } from "../circuit/catalog.ts";
import type { CircuitComponent, CircuitProject } from "../circuit/types.ts";
import { resolveComponentBoardPinEndpoints } from "../simulator/circuit-state.ts";
import type { ServoState, SimulatorSnapshot } from "../simulator/types.ts";
import { clampNumber } from "./math.ts";
import type { RoboticsProject } from "./schema.ts";

export const SERVO_COMPONENT_TYPES = ["servo", "sg90-servo", "mg996r-servo"] as const;

export type RobotJointBindingStatus = "active" | "unwired" | "not-attached" | "unpowered" | "unbound";

export const ROBOT_BINDING_STATUS_LABELS: Readonly<Record<RobotJointBindingStatus, string>> = {
  active: "Active",
  unwired: "Unwired",
  "not-attached": "Not attached",
  unpowered: "Unpowered",
  unbound: "Unbound",
};

export interface RobotJointDriveCommand {
  /** Target joint angle in degrees, clamped to the joint's limits. */
  targetDeg: number;
  /** True only when the circuit binding is active (wired + attached + powered). */
  enabled: boolean;
}

export interface RobotJointBinding {
  jointId: string;
  jointName: string;
  componentId: string;
  componentLabel: string | null;
  status: RobotJointBindingStatus;
  /** Mapped joint target; falls back to home when no sketch command exists. */
  targetDeg: number;
  /** True only for active bindings. */
  enabled: boolean;
  servoAngleDeg: number | null;
  servoPin: number | null;
}

export interface RobotJointDriveResolution {
  joints: Record<string, RobotJointBinding>;
  /** Drives for every actuator-bound joint, including inactive ones. */
  drives: Record<string, RobotJointDriveCommand>;
  activeCount: number;
  totalCount: number;
}

export function isServoComponentType(type: string): boolean {
  return (SERVO_COMPONENT_TYPES as readonly string[]).includes(type);
}

function endpointMatchesServo(
  endpoint: { boardId: string; componentId: string; pin: string },
  servo: ServoState,
  project: CircuitProject,
): boolean {
  if (!servo.attached || servo.pin < 0) return false;
  if (endpoint.boardId !== (servo.boardId ?? project.board)) return false;
  if (servo.boardComponentId && endpoint.componentId !== servo.boardComponentId) return false;
  return resolveBoardPin(endpoint.boardId, endpoint.pin) === servo.pin;
}

export function resolveServoPowered(
  project: CircuitProject,
  snapshot: SimulatorSnapshot,
  component: CircuitComponent,
): boolean {
  const state = snapshot.componentStates?.[component.id];
  if (typeof state?.powered === "boolean") return state.powered;

  // Generic "servo" parts have no simulator state entry yet; fall back to
  // checking that VCC reaches a suitable board rail and GND reaches a board
  // ground pin or a ground symbol through the same electrical graph. Ground
  // symbols are treated as common ground by the circuit solver (matching the
  // SG90/MG996R `powered` state), so generated circuits that terminate servo
  // returns in ground symbols must not be misreported as unpowered.
  const supply = getComponentDefinition(component.type)?.metadata?.supplies?.[0];
  const minVolts = supply?.minVolts ?? 4.5;
  const maxVolts = supply?.maxVolts ?? 6.5;
  const vccOk = resolveComponentBoardPinEndpoints(project, component.id, "VCC")
    .filter((endpoint) => endpoint.boardId !== "ground")
    .some((endpoint) => {
      const rail = getBoardProfile(endpoint.boardId)?.rails?.[endpoint.pin];
      return typeof rail === "number" && rail >= minVolts && rail <= maxVolts;
    });
  if (!vccOk) return false;
  return resolveComponentBoardPinEndpoints(project, component.id, "GND")
    .some((endpoint) =>
      endpoint.boardId === "ground"
      || getBoardProfile(endpoint.boardId)?.groundPins.includes(endpoint.pin));
}

/**
 * Pure binding resolver: circuit snapshot + robot actuator bindings → joint
 * drives. Resolution follows the physical chain in order:
 * servo component exists → SIG reaches a board pin → the sketch attached a
 * Servo instance to that pin → the servo supply is powered → active.
 */
export function resolveRobotJointDrives(
  robot: RoboticsProject,
  project: CircuitProject | null | undefined,
  snapshot: SimulatorSnapshot | null | undefined,
): RobotJointDriveResolution {
  const joints: Record<string, RobotJointBinding> = {};
  const drives: Record<string, RobotJointDriveCommand> = {};
  let activeCount = 0;
  let totalCount = 0;

  for (const joint of robot.joints) {
    const actuator = joint.actuator;
    if (!actuator) continue;
    totalCount += 1;
    const homeTarget = clampNumber(joint.homeDeg, joint.limits.minDeg, joint.limits.maxDeg);
    const base: RobotJointBinding = {
      jointId: joint.id,
      jointName: joint.name,
      componentId: actuator.componentId,
      componentLabel: null,
      status: "unbound",
      targetDeg: homeTarget,
      enabled: false,
      servoAngleDeg: null,
      servoPin: null,
    };

    const component = project?.components.find((candidate) => candidate.id === actuator.componentId);
    if (!project || !snapshot || !component || !isServoComponentType(component.type)) {
      joints[joint.id] = base;
      drives[joint.id] = { targetDeg: base.targetDeg, enabled: false };
      continue;
    }

    let binding: RobotJointBinding = { ...base, componentLabel: component.label };

    const signalEndpoints = resolveComponentBoardPinEndpoints(project, component.id, "SIG")
      .filter((endpoint) => endpoint.boardId !== "ground" && resolveBoardPin(endpoint.boardId, endpoint.pin) !== undefined);
    if (signalEndpoints.length === 0) {
      binding = { ...binding, status: "unwired" };
    } else {
      const servo = snapshot.servos?.find((candidate) =>
        signalEndpoints.some((endpoint) => endpointMatchesServo(endpoint, candidate, project)));
      if (!servo) {
        binding = { ...binding, status: "not-attached" };
      } else {
        const servoAngleDeg = clampNumber(servo.angle, 0, 180);
        const targetDeg = clampNumber(
          actuator.offsetDeg + actuator.direction * servoAngleDeg,
          joint.limits.minDeg,
          joint.limits.maxDeg,
        );
        binding = {
          ...binding,
          servoAngleDeg,
          servoPin: servo.pin,
          targetDeg,
          status: resolveServoPowered(project, snapshot, component) ? "active" : "unpowered",
        };
      }
    }

    if (binding.status === "active") {
      binding.enabled = true;
      activeCount += 1;
    }
    joints[joint.id] = binding;
    drives[joint.id] = { targetDeg: binding.targetDeg, enabled: binding.enabled };
  }

  return { joints, drives, activeCount, totalCount };
}
