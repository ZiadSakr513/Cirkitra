import { getBoardProfile, resolveBoardPin } from "../circuit/boards.ts";
import { getComponentDefinition } from "../circuit/catalog.ts";
import type { CircuitComponent, CircuitProject } from "../circuit/types.ts";
import { resolveComponentBoardPinEndpoints } from "../simulator/circuit-state.ts";
import type { ServoState, SimulatorSnapshot } from "../simulator/types.ts";
import { clampNumber } from "./math.ts";
import {
  DEFAULT_GRIPPER_CLOSED_ANGLE_DEG,
  DEFAULT_GRIPPER_OPEN_ANGLE_DEG,
  gripperActuatorKey,
  jointLimits,
  prismaticActuatorMapping,
  resolveGripperOpenFraction,
  type RoboticsProject,
  type RobotJointType,
} from "./schema.ts";

export const SERVO_COMPONENT_TYPES = ["servo", "sg90-servo", "mg996r-servo"] as const;
export const STEPPER_COMPONENT_TYPES = [
  "stepper-28byj-48",
  "bipolar-stepper-motor",
  "nema17-stepper-17hs4401s",
] as const;

export type RobotJointBindingStatus = "active" | "unwired" | "not-attached" | "unpowered" | "unbound";

export const ROBOT_BINDING_STATUS_LABELS: Readonly<Record<RobotJointBindingStatus, string>> = {
  active: "Active",
  unwired: "Unwired",
  "not-attached": "Not attached",
  unpowered: "Unpowered",
  unbound: "Unbound",
};

export interface RobotJointDriveCommand {
  /** Native target: degrees for angular joints, meters for prismatic joints. */
  targetDeg: number;
  /** Wheel/continuous joints driven by a DC motor: target angular velocity in deg/s. */
  targetVelocityDegPerSec?: number;
  /** True only when the circuit binding is active (wired + attached + powered). */
  enabled: boolean;
}

export interface RobotJointBinding {
  jointId: string;
  jointName: string;
  componentId: string;
  componentLabel: string | null;
  status: RobotJointBindingStatus;
  /** Joint type (revolute/continuous use degrees, prismatic uses meters). */
  jointType?: RobotJointType;
  /** Mapped joint target (native units); falls back to home when no sketch command exists. */
  targetDeg: number;
  /** Motor-driven wheel joints: target angular velocity in deg/s. */
  targetVelocityDegPerSec?: number;
  /** Actuator kind backing this joint. */
  drive?: "servo" | "dcMotor" | "stepper";
  /** True only for active bindings. */
  enabled: boolean;
  servoAngleDeg: number | null;
  servoPin: number | null;
}

export interface RobotGripperBinding {
  gripperKey: string;
  linkId: string;
  linkName: string;
  componentId: string;
  componentLabel: string | null;
  status: RobotJointBindingStatus;
  /** 0 = closed jaws, 1 = fully open jaws. */
  openFraction: number;
  enabled: boolean;
  servoAngleDeg: number | null;
  servoPin: number | null;
  closedAngleDeg: number;
  openAngleDeg: number;
}

export interface RobotGripperDriveCommand {
  openFraction: number;
  enabled: boolean;
}

export interface RobotJointDriveResolution {
  joints: Record<string, RobotJointBinding>;
  /** Drives for every actuator-bound joint, including inactive ones. */
  drives: Record<string, RobotJointDriveCommand>;
  /** Actuated gripper servo bindings keyed by gripperActuatorKey(linkId, partIndex). */
  grippers: Record<string, RobotGripperBinding>;
  /** Jaw drives for every actuator-bound gripper. */
  gripperDrives: Record<string, RobotGripperDriveCommand>;
  activeCount: number;
  totalCount: number;
}

interface ResolvedServoSignal {
  status: RobotJointBindingStatus;
  componentLabel: string | null;
  servoAngleDeg: number | null;
  servoPin: number | null;
}

function resolveServoSignal(
  project: CircuitProject | null | undefined,
  snapshot: SimulatorSnapshot | null | undefined,
  actuator: { componentId: string },
): ResolvedServoSignal {
  const component = project?.components.find((candidate) => candidate.id === actuator.componentId);
  if (!project || !snapshot || !component || !isServoComponentType(component.type)) {
    return { status: "unbound", componentLabel: null, servoAngleDeg: null, servoPin: null };
  }
  const componentLabel = component.label;
  const signalEndpoints = resolveComponentBoardPinEndpoints(project, component.id, "SIG")
    .filter((endpoint) => endpoint.boardId !== "ground" && resolveBoardPin(endpoint.boardId, endpoint.pin) !== undefined);
  if (signalEndpoints.length === 0) {
    return { status: "unwired", componentLabel, servoAngleDeg: null, servoPin: null };
  }
  const servo = snapshot.servos?.find((candidate) =>
    signalEndpoints.some((endpoint) => endpointMatchesServo(endpoint, candidate, project)));
  if (!servo) {
    return { status: "not-attached", componentLabel, servoAngleDeg: null, servoPin: null };
  }
  return {
    status: resolveServoPowered(project, snapshot, component) ? "active" : "unpowered",
    componentLabel,
    servoAngleDeg: clampNumber(servo.angle, 0, 180),
    servoPin: servo.pin,
  };
}

export function isServoComponentType(type: string): boolean {
  return (SERVO_COMPONENT_TYPES as readonly string[]).includes(type);
}

export function isStepperComponentType(type: string): boolean {
  return (STEPPER_COMPONENT_TYPES as readonly string[]).includes(type);
}

const DEFAULT_STEPPER_FULL_STEPS: Readonly<Record<string, number>> = {
  "stepper-28byj-48": 2048,
  "bipolar-stepper-motor": 200,
  "nema17-stepper-17hs4401s": 200,
};

/** Cumulative stepper shaft angle from simulator step counts (unwrapped beyond 360°). */
export function stepperCumulativeAngleDeg(
  component: { type: string; properties?: Record<string, unknown> },
  state: { readings?: Record<string, number> },
): number | null {
  const steps = state.readings?.steps;
  if (typeof steps !== "number" || !Number.isFinite(steps)) return null;
  const rawSteps = Number(component.properties?.stepsPerRevolution);
  const stepsPerRevolution = Number.isFinite(rawSteps) && rawSteps > 0
    ? rawSteps
    : DEFAULT_STEPPER_FULL_STEPS[component.type] ?? 200;
  const microstep = Math.max(1, Number(state.readings?.microstep ?? 1) || 1);
  return (steps * 360) / (stepsPerRevolution * microstep);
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
  const grippers: Record<string, RobotGripperBinding> = {};
  const gripperDrives: Record<string, RobotGripperDriveCommand> = {};
  let activeCount = 0;
  let totalCount = 0;

  for (const joint of robot.joints) {
    const actuator = joint.actuator;
    if (!actuator) continue;
    totalCount += 1;
    const limits = jointLimits(joint);
    const home = joint.type === "prismatic" ? joint.homeMeters : joint.homeDeg;
    const homeTarget = limits ? clampNumber(home, limits.min, limits.max) : home;
    if ((actuator.drive ?? "servo") === "dcMotor") {
      const component = project?.components.find((candidate) => candidate.id === actuator.componentId);
      const state = snapshot?.componentStates?.[actuator.componentId];
      let status: RobotJointBindingStatus = "unbound";
      let enabled = false;
      let targetVelocityDegPerSec: number | undefined;
      if (project && snapshot && component && component.type === "dc-motor") {
        if (!state) {
          status = "not-attached";
        } else if (!state.powered) {
          status = "unpowered";
        } else {
          status = "active";
          const direction = state.direction;
          const speed = clampNumber(state.speed ?? 0, 0, 1);
          const moving = direction === "forward" || direction === "reverse";
          const signed = moving ? (direction === "forward" ? 1 : -1) : 0;
          const maxSpeed = actuator.maxSpeedDegPerSec ?? 360;
          targetVelocityDegPerSec = signed * actuator.direction * speed * maxSpeed;
          enabled = direction !== "coast";
        }
      } else if (project && component && component.type !== "dc-motor") {
        status = "unbound";
      }
      const binding: RobotJointBinding = {
        jointId: joint.id,
        jointName: joint.name,
        componentId: actuator.componentId,
        componentLabel: component?.label ?? null,
        status,
        jointType: joint.type,
        drive: "dcMotor",
        targetDeg: homeTarget,
        targetVelocityDegPerSec,
        enabled,
        servoAngleDeg: null,
        servoPin: null,
      };
      if (status === "active") activeCount += 1;
      joints[joint.id] = binding;
      drives[joint.id] = {
        targetDeg: homeTarget,
        ...(targetVelocityDegPerSec !== undefined ? { targetVelocityDegPerSec } : {}),
        enabled,
      };
      continue;
    }
    if (actuator.drive === "stepper") {
      const component = project?.components.find((candidate) => candidate.id === actuator.componentId);
      const state = snapshot?.componentStates?.[actuator.componentId];
      let status: RobotJointBindingStatus = "unbound";
      let enabled = false;
      let targetDeg = homeTarget;
      if (project && snapshot && component && isStepperComponentType(component.type)) {
        if (!state) {
          status = "not-attached";
        } else if (!state.powered) {
          status = "unpowered";
        } else {
          const cumulative = stepperCumulativeAngleDeg(component, state);
          if (cumulative === null) {
            status = "not-attached";
          } else {
            status = "active";
            if (joint.type === "prismatic") {
              const meters = home + actuator.direction * cumulative * (actuator.metersPerDeg ?? 0.001);
              targetDeg = clampNumber(meters, joint.limits.minMeters, joint.limits.maxMeters);
            } else {
              const mapped = actuator.offsetDeg + actuator.direction * cumulative;
              targetDeg = joint.type === "continuous" ? mapped : clampNumber(mapped, joint.limits.minDeg, joint.limits.maxDeg);
            }
            enabled = true;
          }
        }
      }
      const binding: RobotJointBinding = {
        jointId: joint.id,
        jointName: joint.name,
        componentId: actuator.componentId,
        componentLabel: component?.label ?? null,
        status,
        jointType: joint.type,
        drive: "stepper",
        targetDeg,
        enabled,
        servoAngleDeg: null,
        servoPin: null,
      };
      if (status === "active") activeCount += 1;
      joints[joint.id] = binding;
      drives[joint.id] = { targetDeg, enabled };
      continue;
    }
    const signal = resolveServoSignal(project, snapshot, actuator);
    let targetDeg = homeTarget;
    if (signal.servoAngleDeg !== null) {
      if (joint.type === "prismatic") {
        const mapping = prismaticActuatorMapping(actuator, joint.homeMeters);
        const meters = mapping.offsetMeters + actuator.direction * signal.servoAngleDeg * mapping.metersPerDeg;
        targetDeg = clampNumber(meters, joint.limits.minMeters, joint.limits.maxMeters);
      } else {
        const mapped = actuator.offsetDeg + actuator.direction * signal.servoAngleDeg;
        targetDeg = joint.type === "continuous" ? mapped : clampNumber(mapped, joint.limits.minDeg, joint.limits.maxDeg);
      }
    }
    const binding: RobotJointBinding = {
      jointId: joint.id,
      jointName: joint.name,
      componentId: actuator.componentId,
      componentLabel: signal.componentLabel,
      status: signal.status,
      jointType: joint.type,
      drive: "servo",
      targetDeg,
      enabled: signal.status === "active",
      servoAngleDeg: signal.servoAngleDeg,
      servoPin: signal.servoPin,
    };
    if (binding.status === "active") activeCount += 1;
    joints[joint.id] = binding;
    drives[joint.id] = { targetDeg: binding.targetDeg, enabled: binding.enabled };
  }

  for (const link of robot.links) {
    link.parts.forEach((part, partIndex) => {
      if (part.kind !== "gripper" || !part.actuator) return;
      const actuator = part.actuator;
      const gripperKey = gripperActuatorKey(link.id, partIndex);
      const closedAngleDeg = actuator.closedAngleDeg ?? DEFAULT_GRIPPER_CLOSED_ANGLE_DEG;
      const openAngleDeg = actuator.openAngleDeg ?? DEFAULT_GRIPPER_OPEN_ANGLE_DEG;
      totalCount += 1;
      const signal = resolveServoSignal(project, snapshot, actuator);
      const openFraction = signal.servoAngleDeg === null
        ? 0
        : resolveGripperOpenFraction(actuator, signal.servoAngleDeg);
      const binding: RobotGripperBinding = {
        gripperKey,
        linkId: link.id,
        linkName: link.name,
        componentId: actuator.componentId,
        componentLabel: signal.componentLabel,
        status: signal.status,
        openFraction,
        enabled: signal.status === "active",
        servoAngleDeg: signal.servoAngleDeg,
        servoPin: signal.servoPin,
        closedAngleDeg,
        openAngleDeg,
      };
      if (binding.status === "active") activeCount += 1;
      grippers[gripperKey] = binding;
      gripperDrives[gripperKey] = { openFraction: binding.openFraction, enabled: binding.enabled };
    });
  }

  return { joints, drives, grippers, gripperDrives, activeCount, totalCount };
}
