import type { CircuitProject } from "../circuit/types.ts";
import type { MotorSupplyLoad } from "../simulator/motor-loads.ts";
import { resolveMotorSupplyChannel, resolveStepperDriverSupply } from "../simulator/motor-loads.ts";
import type { ServoSupplyLoad } from "../simulator/servo-loads.ts";
import type { SimulatorSnapshot } from "../simulator/types.ts";
import { resolveComponentBoardPinEndpoints } from "../simulator/circuit-state.ts";
import { getBoardProfile } from "../circuit/boards.ts";
import { GRIPPER_JAW_LEVER_ARM_M } from "./parts.ts";
import { gripperActuatorKey, jointHomeValue, type RoboticsProject } from "./schema.ts";
import { resolveServoSpec, type EffectiveServoSpec, type ServoModelId } from "./servos.ts";

export const SERVO_ELECTRICAL_DEFAULTS = {
  /** Voltage below minVoltageV (and above the floor) is a weak supply. */
  brownoutMarginV: 0.8,
  stallSpeedDegPerSec: 8,
  stallTorqueFraction: 0.98,
  stallErrorDeg: 5,
  stallDurationSec: 0.25,
  /** Torque is held off briefly after brownout so recovery cannot chatter. */
  brownoutHoldoffSec: 0.25,
  /** Fraction of stall current that triggers a high-current warning. */
  overCurrentFraction: 0.8,
} as const;

export type ServoElectricalStatus = "off" | "ok" | "weak-supply" | "brownout" | "over-current" | "stalled";

export interface ServoElectricalFlags {
  weakSupply: boolean;
  brownout: boolean;
  overCurrent: boolean;
  stalled: boolean;
  stallCandidate: boolean;
}

export interface ServoElectricalInput {
  spec: EffectiveServoSpec;
  supplyAvailable: boolean;
  supplyVoltageV: number | null;
  /** True only when torque is commanded on (active binding and servo power). */
  enabled: boolean;
  targetErrorDeg: number;
  torqueNm: number;
  angularVelocityRadPerSec: number;
}

export interface ServoElectricalEvaluation {
  status: ServoElectricalStatus;
  flags: ServoElectricalFlags;
  supplyVoltageV: number;
  brownoutFloorV: number;
  torqueScale: number;
  speedScale: number;
  ratedTorqueNm: number;
  availableTorqueNm: number;
  availableSpeedDegPerSec: number;
  torqueLoadFraction: number;
  speedFraction: number;
  currentA: number;
  stallDurationSec: number;
}

export type RobotElectricalDeviceKind = "servo" | "dcMotor" | "stepper" | "gripper";

export interface RobotElectricalSupply {
  available: boolean;
  voltageV: number;
  /** Circuit component type for motor/stepper current model selection. */
  componentType?: string;
  /** Rated/full-drive current for a DC motor or rated phase current for a stepper. */
  ratedCurrentA?: number;
}

export interface RobotJointTelemetrySample {
  angleDeg: number;
  targetDeg?: number;
  torqueNm: number;
  angularVelocityRadPerSec?: number;
  enabled?: boolean;
}

export interface RobotGripperTelemetrySample {
  openFraction: number;
  targetFraction?: number;
  jawForceN?: number;
  enabled?: boolean;
}

export interface RobotElectricalTelemetry {
  simTimeSec: number;
  joints: Readonly<Record<string, RobotJointTelemetrySample>>;
  grippers?: Readonly<Record<string, RobotGripperTelemetrySample>>;
}

export interface RobotElectricalTrackerState {
  lastSimTimeSec: number;
  stallSinceSec: Record<string, number>;
  brownoutUntilSec: Record<string, number>;
  /** Last measured gripper opening per gripper key, used to estimate jaw speed. */
  gripperSamples: Record<string, { timeSec: number; openFraction: number }>;
}

export interface RobotElectricalReading extends ServoElectricalEvaluation {
  jointId: string;
  jointName: string;
  componentId: string;
  servoModel: ServoModelId;
  spec: EffectiveServoSpec;
  targetDeg: number;
  angleDeg: number;
  torqueNm: number;
  angularVelocityRadPerSec: number;
  enabled: boolean;
  /** Actuator family; gripper readings are keyed by gripperActuatorKey. */
  deviceKind: RobotElectricalDeviceKind;
  gripperKey?: string;
  jawForceN?: number;
}

export type RobotElectricalWarningCode =
  | "ROBOT_WEAK_SUPPLY"
  | "ROBOT_SERVO_BROWNOUT"
  | "ROBOT_SERVO_OVERCURRENT"
  | "ROBOT_SERVO_STALL"
  | "ROBOT_GRIPPER_WEAK_SUPPLY"
  | "ROBOT_GRIPPER_BROWNOUT"
  | "ROBOT_GRIPPER_OVERCURRENT"
  | "ROBOT_GRIPPER_STALL";

export interface RobotElectricalWarning {
  code: RobotElectricalWarningCode;
  severity: "warning";
  jointId: string;
  componentId: string;
  message: string;
  deviceKind?: RobotElectricalDeviceKind;
  gripperKey?: string;
}

export interface RobotElectricalResult {
  readings: Record<string, RobotElectricalReading>;
  loads: ServoSupplyLoad[];
  /** Current demand for DC motor drivers (used by the simulator DC motor load override). */
  motorLoads: MotorSupplyLoad[];
  warnings: RobotElectricalWarning[];
  totalCurrentA: number;
  minSupplyVoltageV: number | null;
  tracker: RobotElectricalTrackerState;
}

export function createRobotElectricalTrackerState(): RobotElectricalTrackerState {
  return { lastSimTimeSec: 0, stallSinceSec: {}, brownoutUntilSec: {}, gripperSamples: {} };
}

const DEFAULT_DC_MOTOR_FULL_DRIVE_A = 0.2;
const STEPPER_RATED_CURRENT_A: Readonly<Record<string, number>> = {
  "stepper-28byj-48": 0.24,
  "bipolar-stepper-motor": 1.0,
  "nema17-stepper-17hs4401s": 1.2,
};

function stepperRatedCurrentA(componentType: string | undefined): number {
  return (componentType && STEPPER_RATED_CURRENT_A[componentType]) || STEPPER_RATED_CURRENT_A["stepper-28byj-48"]!;
}

function electricalSpecForActuator(
  actuator: NonNullable<RoboticsProject["joints"][number]["actuator"]>,
  supply: RobotElectricalSupply | undefined,
): EffectiveServoSpec {
  const base = resolveServoSpec(actuator.servoModel ?? "generic", {
    maxTorqueNm: actuator.maxTorqueNm,
    maxSpeedDegPerSec: actuator.maxSpeedDegPerSec,
  });
  const drive = actuator.drive ?? "servo";
  if (drive === "dcMotor") {
    const rated = Math.max(0.001, Math.min(20,
      typeof supply?.ratedCurrentA === "number" && Number.isFinite(supply.ratedCurrentA)
        ? supply.ratedCurrentA
        : DEFAULT_DC_MOTOR_FULL_DRIVE_A));
    return {
      ...base,
      noLoadCurrentA: rated,
      holdingCurrentA: 0,
      stallCurrentA: rated * 4,
    };
  }
  if (drive === "stepper") {
    const rated = Math.max(0.001, Math.min(20,
      typeof supply?.ratedCurrentA === "number" && Number.isFinite(supply.ratedCurrentA)
        ? supply.ratedCurrentA
        : stepperRatedCurrentA(supply?.componentType)));
    return {
      ...base,
      noLoadCurrentA: rated * 0.5,
      holdingCurrentA: rated * 0.8,
      stallCurrentA: rated * 1.5,
    };
  }
  return base;
}

function actuatorDeviceKind(drive: "servo" | "dcMotor" | "stepper" | undefined): RobotElectricalDeviceKind {
  return drive ?? "servo";
}

export function brownoutFloorFor(spec: Pick<EffectiveServoSpec, "minVoltageV">): number {
  return Math.max(0, spec.minVoltageV - SERVO_ELECTRICAL_DEFAULTS.brownoutMarginV);
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const finiteOr = (value: number | undefined, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

function offEvaluation(spec: EffectiveServoSpec, supplyVoltageV: number): ServoElectricalEvaluation {
  return {
    status: "off",
    flags: { weakSupply: false, brownout: false, overCurrent: false, stalled: false, stallCandidate: false },
    supplyVoltageV,
    brownoutFloorV: brownoutFloorFor(spec),
    torqueScale: 0,
    speedScale: 0,
    ratedTorqueNm: spec.maxTorqueNm,
    availableTorqueNm: 0,
    availableSpeedDegPerSec: 0,
    torqueLoadFraction: 0,
    speedFraction: 0,
    currentA: 0,
    stallDurationSec: 0,
  };
}

function brownoutEvaluation(spec: EffectiveServoSpec, supplyVoltageV: number): ServoElectricalEvaluation {
  return {
    ...offEvaluation(spec, supplyVoltageV),
    status: "brownout",
    flags: { weakSupply: true, brownout: true, overCurrent: false, stalled: false, stallCandidate: false },
  };
}

/**
 * Pure single-servo electrical model:
 * - supply voltage scales available torque and no-load speed;
 * - below minVoltageV torque/speed taper to zero at the brownout floor;
 * - current blends no-load/rotational draw with torque-proportional draw up
 *   to stall current, with holding current as the stationary minimum;
 * - stall is flagged as a candidate when torque saturates at low speed while
 *   a position error remains (duration/latching happens in the robot monitor).
 */
export function evaluateServoElectrical(input: ServoElectricalInput): ServoElectricalEvaluation {
  const { spec } = input;
  const voltage = Math.max(0, finiteOr(input.supplyVoltageV ?? undefined, 0));
  if (!input.supplyAvailable || !input.enabled || input.supplyVoltageV === null || !Number.isFinite(input.supplyVoltageV)) {
    return offEvaluation(spec, voltage);
  }
  const floor = brownoutFloorFor(spec);
  if (voltage <= floor + 1e-9) return brownoutEvaluation(spec, voltage);

  const nominalRatio = Math.min(1.25, voltage / Math.max(0.1, spec.nominalVoltageV));
  const ramp = voltage < spec.minVoltageV
    ? clamp((voltage - floor) / Math.max(1e-6, spec.minVoltageV - floor), 0, 1)
    : 1;
  const torqueScale = nominalRatio * ramp;
  const speedScale = torqueScale;
  const availableTorqueNm = spec.maxTorqueNm * torqueScale;
  const availableSpeedDegPerSec = spec.noLoadSpeedDegPerSec * speedScale;
  const torqueNm = finiteOr(input.torqueNm, 0);
  const omega = finiteOr(input.angularVelocityRadPerSec, 0);
  const torqueLoadFraction = clamp(Math.abs(torqueNm) / Math.max(1e-9, spec.maxTorqueNm), 0, 1);
  const availableSpeedRad = (availableSpeedDegPerSec * Math.PI) / 180;
  const speedFraction = availableSpeedRad > 1e-9 ? clamp(Math.abs(omega) / availableSpeedRad, 0, 1) : 0;
  const currentA = availableTorqueNm > 0
    ? Math.max(
      spec.holdingCurrentA,
      Math.min(
        spec.stallCurrentA,
        spec.noLoadCurrentA * speedFraction + spec.stallCurrentA * torqueLoadFraction,
      ),
    )
    : 0;
  const weakSupply = voltage < spec.minVoltageV;
  const overCurrent = currentA >= spec.stallCurrentA * SERVO_ELECTRICAL_DEFAULTS.overCurrentFraction - 1e-9;
  const targetErrorDeg = finiteOr(input.targetErrorDeg, 0);
  const stallSpeedRad = (SERVO_ELECTRICAL_DEFAULTS.stallSpeedDegPerSec * Math.PI) / 180;
  const stallCandidate = availableTorqueNm > 0
    && Math.abs(torqueNm) >= availableTorqueNm * SERVO_ELECTRICAL_DEFAULTS.stallTorqueFraction - 1e-9
    && Math.abs(omega) <= stallSpeedRad + 1e-9
    && Math.abs(targetErrorDeg) >= SERVO_ELECTRICAL_DEFAULTS.stallErrorDeg;
  const status: ServoElectricalStatus = overCurrent ? "over-current" : weakSupply ? "weak-supply" : "ok";
  return {
    status,
    flags: { weakSupply, brownout: false, overCurrent, stalled: false, stallCandidate },
    supplyVoltageV: voltage,
    brownoutFloorV: floor,
    torqueScale,
    speedScale,
    ratedTorqueNm: spec.maxTorqueNm,
    availableTorqueNm,
    availableSpeedDegPerSec,
    torqueLoadFraction,
    speedFraction,
    currentA,
    stallDurationSec: 0,
  };
}

function railFallbackVoltage(
  circuit: CircuitProject | null | undefined,
  componentId: string,
  spec: EffectiveServoSpec,
): number {
  if (!circuit) return spec.nominalVoltageV;
  for (const endpoint of resolveComponentBoardPinEndpoints(circuit, componentId, "VCC")) {
    if (endpoint.boardId === "ground") continue;
    const rail = getBoardProfile(endpoint.boardId)?.rails[endpoint.pin];
    if (typeof rail === "number" && Number.isFinite(rail)) return rail;
  }
  return spec.nominalVoltageV;
}

function sourceVoltageForPin(
  circuit: CircuitProject | null | undefined,
  snapshot: SimulatorSnapshot | null | undefined,
  componentId: string,
  pin: string,
): number | undefined {
  if (!circuit) return undefined;
  const parent = new Map<string, string>();
  const find = (value: string): string => {
    if (!parent.has(value)) parent.set(value, value);
    const current = parent.get(value)!;
    if (current === value) return value;
    const root = find(current);
    parent.set(value, root);
    return root;
  };
  const join = (a: string, b: string) => {
    const rootA = find(a), rootB = find(b);
    if (rootA !== rootB) parent.set(rootB, rootA);
  };
  for (const wire of circuit.connections) {
    join(`${wire.from.componentId}:${wire.from.pin}`, `${wire.to.componentId}:${wire.to.pin}`);
  }
  const target = find(`${componentId}:${pin}`);
  for (const source of circuit.components) {
    if (!["dc-supply", "battery-9v", "battery-cell"].includes(source.type)) continue;
    if (find(`${source.id}:+`) !== target) continue;
    const measured = snapshot?.componentStates?.[source.id]?.readings?.voltage;
    if (typeof measured === "number" && Number.isFinite(measured) && measured > 0) return measured;
    const configured = Number(source.properties?.voltage);
    if (Number.isFinite(configured) && configured > 0) return configured;
  }
  return undefined;
}

function ratedCurrentForMotorComponent(type: string | undefined, properties: CircuitProject["components"][number]["properties"] | undefined): number | undefined {
  if (type === "dc-motor") {
    const configured = Number(properties?.currentAtFullDrive ?? DEFAULT_DC_MOTOR_FULL_DRIVE_A);
    return Number.isFinite(configured) ? Math.max(0, Math.min(20, configured)) : DEFAULT_DC_MOTOR_FULL_DRIVE_A;
  }
  if (type && STEPPER_RATED_CURRENT_A[type] !== undefined) return STEPPER_RATED_CURRENT_A[type];
  if (type && type.startsWith("stepper-")) return stepperRatedCurrentA(type);
  if (type?.includes("stepper")) return stepperRatedCurrentA(type);
  return undefined;
}

/** Resolve each actuated joint's (and gripper's) supply presence and terminal voltage from the live circuit. */
export function resolveRobotElectricalSupplies(
  robot: RoboticsProject,
  circuit: CircuitProject | null | undefined,
  snapshot: SimulatorSnapshot | null | undefined,
  bindings: Readonly<Record<string, { status: string }>> | null | undefined,
  gripperBindings?: Readonly<Record<string, { status: string }>> | null,
): Record<string, RobotElectricalSupply> {
  const supplies: Record<string, RobotElectricalSupply> = {};
  for (const joint of robot.joints) {
    const actuator = joint.actuator;
    if (!actuator) continue;
    const drive = actuator.drive ?? "servo";
    const baseSpec = resolveServoSpec(actuator.servoModel ?? "generic", {
      maxTorqueNm: actuator.maxTorqueNm,
      maxSpeedDegPerSec: actuator.maxSpeedDegPerSec,
    });
    const binding = bindings?.[joint.id];
    const component = circuit?.components.find((candidate) => candidate.id === actuator.componentId);
    const state = snapshot?.componentStates?.[actuator.componentId];
    if (bindings) {
      if (binding?.status !== "active" || !component) {
        supplies[joint.id] = { available: false, voltageV: 0 };
        continue;
      }
    } else if (state && !state.powered) {
      supplies[joint.id] = { available: false, voltageV: 0 };
      continue;
    }
    const motorExtras: Partial<RobotElectricalSupply> = {};
    if (drive === "dcMotor" || drive === "stepper") {
      if (component?.type) motorExtras.componentType = component.type;
      const rated = ratedCurrentForMotorComponent(component?.type, component?.properties);
      if (rated !== undefined) motorExtras.ratedCurrentA = rated;
    }
    const measured = state?.readings?.voltage;
    let voltageV = typeof measured === "number" && Number.isFinite(measured) && measured > 0
      ? measured
      : undefined;
    if (voltageV === undefined && circuit && (drive === "dcMotor" || drive === "stepper")) {
      const driverSupply = drive === "dcMotor"
        ? resolveMotorSupplyChannel(circuit, actuator.componentId)
        : resolveStepperDriverSupply(circuit, actuator.componentId);
      if (driverSupply) {
        const sourceVoltage = sourceVoltageForPin(circuit, snapshot, driverSupply.driverId, driverSupply.supplyPin);
        if (sourceVoltage !== undefined) voltageV = sourceVoltage;
      }
    }
    if (voltageV === undefined) voltageV = railFallbackVoltage(circuit, actuator.componentId, baseSpec);
    supplies[joint.id] = { available: true, voltageV, ...motorExtras };
  }

  for (const link of robot.links) {
    link.parts.forEach((part, partIndex) => {
      if (part.kind !== "gripper" || !part.actuator) return;
      const key = gripperActuatorKey(link.id, partIndex);
      const actuator = part.actuator;
      const spec = resolveServoSpec(actuator.servoModel ?? "generic", {});
      const component = circuit?.components.find((candidate) => candidate.id === actuator.componentId);
      const state = snapshot?.componentStates?.[actuator.componentId];
      if (gripperBindings) {
        if (gripperBindings[key]?.status !== "active" || !component) {
          supplies[key] = { available: false, voltageV: 0 };
          return;
        }
      } else if (state && !state.powered) {
        supplies[key] = { available: false, voltageV: 0 };
        return;
      }
      const measured = state?.readings?.voltage;
      const voltageV = typeof measured === "number" && Number.isFinite(measured) && measured > 0
        ? measured
        : railFallbackVoltage(circuit, actuator.componentId, spec);
      supplies[key] = { available: true, voltageV };
    });
  }
  return supplies;
}

/**
 * Evaluate all actuated joints with stall/brownout timers and produce warnings,
 * drive scaling values, and smoothed-load inputs for the circuit simulator.
 * Pure: the input tracker is not mutated; use result.tracker for the next call.
 */
export function evaluateRobotElectrical(input: {
  robot: RoboticsProject;
  drives?: Readonly<Record<string, { targetDeg: number; enabled: boolean; targetVelocityDegPerSec?: number }>> | null;
  supplies: Readonly<Record<string, RobotElectricalSupply>>;
  telemetry?: RobotElectricalTelemetry | null;
  tracker?: RobotElectricalTrackerState;
  /** Circuit context enables motor driver load mapping and stepper driver currents. */
  circuit?: CircuitProject | null;
}): RobotElectricalResult {
  const { robot, telemetry } = input;
  const timeSec = telemetry ? finiteOr(telemetry.simTimeSec, 0) : 0;
  const previous = input.tracker ?? createRobotElectricalTrackerState();
  const timeReset = timeSec + 1e-9 < previous.lastSimTimeSec;
  const previousStall = timeReset ? {} : previous.stallSinceSec;
  const previousBrownout = timeReset ? {} : previous.brownoutUntilSec;
  const previousGripperSamples = timeReset ? {} : (previous.gripperSamples ?? {});
  const tracker: RobotElectricalTrackerState = {
    lastSimTimeSec: timeSec,
    stallSinceSec: {},
    brownoutUntilSec: {},
    gripperSamples: {},
  };
  const readings: Record<string, RobotElectricalReading> = {};
  const loads: ServoSupplyLoad[] = [];
  const motorLoads: MotorSupplyLoad[] = [];
  const warnings: RobotElectricalWarning[] = [];
  let totalCurrentA = 0;
  let minSupplyVoltageV: number | null = null;

  for (const joint of robot.joints) {
    const actuator = joint.actuator;
    if (!actuator) continue;
    const jointDriveKind = actuatorDeviceKind(actuator.drive);
    const supply = input.supplies[joint.id] ?? { available: false, voltageV: 0 };
    const spec = electricalSpecForActuator(actuator, supply);
    const home = jointHomeValue(joint);
    const drive = input.drives?.[joint.id];
    const sample = telemetry?.joints[joint.id];
    const angleDeg = finiteOr(sample?.angleDeg, home);
    const targetDeg = finiteOr(drive?.targetDeg ?? sample?.targetDeg, home);
    const torqueNm = finiteOr(sample?.torqueNm, 0);
    const angularVelocityRadPerSec = finiteOr(sample?.angularVelocityRadPerSec, 0);
    const commandedEnabled = drive ? drive.enabled : true;
    const enabled = commandedEnabled && (sample?.enabled ?? true);
    const available = supply.available && enabled;
    const rawBase = evaluateServoElectrical({
      spec,
      supplyAvailable: supply.available,
      supplyVoltageV: supply.voltageV,
      enabled,
      targetErrorDeg: jointDriveKind === "dcMotor" ? 0 : targetDeg - angleDeg,
      torqueNm,
      angularVelocityRadPerSec,
    });
    const stallSpeedRad = (SERVO_ELECTRICAL_DEFAULTS.stallSpeedDegPerSec * Math.PI) / 180;
    const motorStallCandidate = jointDriveKind === "dcMotor"
      && available
      && rawBase.availableTorqueNm > 0
      && Math.abs(torqueNm) >= rawBase.availableTorqueNm * SERVO_ELECTRICAL_DEFAULTS.stallTorqueFraction - 1e-9
      && Math.abs(angularVelocityRadPerSec) <= stallSpeedRad + 1e-9
      && Math.abs(drive?.targetVelocityDegPerSec ?? 0) > 1;
    const raw = jointDriveKind === "dcMotor"
      ? { ...rawBase, flags: { ...rawBase.flags, stallCandidate: motorStallCandidate } }
      : rawBase;

    let effective = raw;
    let stallDurationSec = 0;
    if (available) {
      let brownoutUntil = previousBrownout[joint.id];
      if (raw.flags.brownout) {
        brownoutUntil = Math.max(brownoutUntil ?? timeSec, timeSec + SERVO_ELECTRICAL_DEFAULTS.brownoutHoldoffSec);
      }
      const latched = brownoutUntil !== undefined && brownoutUntil > timeSec + 1e-9;
      if (latched) {
        effective = {
          ...raw,
          status: "brownout",
          flags: { ...raw.flags, weakSupply: raw.flags.weakSupply, brownout: true, overCurrent: false, stalled: false, stallCandidate: false },
          torqueScale: 0,
          speedScale: 0,
          availableTorqueNm: 0,
          availableSpeedDegPerSec: 0,
          torqueLoadFraction: 0,
          speedFraction: 0,
          currentA: 0,
        };
        tracker.brownoutUntilSec[joint.id] = brownoutUntil!;
      }
      const stallCandidate = available
        && effective.torqueScale > 0
        && effective.flags.stallCandidate;
      if (stallCandidate) {
        const since = previousStall[joint.id] ?? timeSec;
        stallDurationSec = Math.max(0, timeSec - since);
        tracker.stallSinceSec[joint.id] = since;
        effective = { ...effective, stallDurationSec };
        if (stallDurationSec >= SERVO_ELECTRICAL_DEFAULTS.stallDurationSec - 1e-9) {
          effective = {
            ...effective,
            status: "stalled",
            flags: { ...effective.flags, stalled: true },
          };
        }
      }
    }

    const steeringKind = jointDriveKind;
    const driveLabel = steeringKind === "dcMotor" ? "DC motor" : steeringKind === "stepper" ? "stepper" : "servo";
    const stepperChannel = steeringKind === "stepper" && input.circuit
      ? resolveStepperDriverSupply(input.circuit, actuator.componentId)
      : null;
    const motorChannel = steeringKind === "dcMotor" && input.circuit
      ? resolveMotorSupplyChannel(input.circuit, actuator.componentId)
      : null;
    const reading: RobotElectricalReading = {
      ...effective,
      jointId: joint.id,
      jointName: joint.name,
      componentId: actuator.componentId,
      servoModel: spec.baseModel,
      spec,
      targetDeg,
      angleDeg,
      torqueNm,
      angularVelocityRadPerSec,
      enabled,
      deviceKind: steeringKind,
    };
    readings[joint.id] = reading;
    loads.push({
      componentId: stepperChannel?.driverId ?? actuator.componentId,
      currentA: effective.currentA,
      status: effective.status,
      stalled: effective.flags.stalled,
      overCurrent: effective.flags.overCurrent,
      brownout: effective.flags.brownout,
      weakSupply: effective.flags.weakSupply,
      availableTorqueNm: effective.availableTorqueNm,
      ...(stepperChannel ? { supplyPin: stepperChannel.supplyPin, returnPin: stepperChannel.returnPin } : {}),
    });
    if (available && steeringKind === "dcMotor" && motorChannel && effective.currentA > 0) {
      motorLoads.push({
        motorId: actuator.componentId,
        driverId: motorChannel.driverId,
        supplyPin: motorChannel.supplyPin,
        returnPin: motorChannel.returnPin,
        current: effective.currentA,
      });
    }
    if (available) {
      totalCurrentA += effective.currentA;
      minSupplyVoltageV = minSupplyVoltageV === null
        ? effective.supplyVoltageV
        : Math.min(minSupplyVoltageV, effective.supplyVoltageV);
      if (effective.flags.brownout) {
        warnings.push({
          code: "ROBOT_SERVO_BROWNOUT",
          severity: "warning",
          jointId: joint.id,
          componentId: actuator.componentId,
          deviceKind: steeringKind,
          message: `${joint.name}: ${driveLabel} brownout at ${effective.supplyVoltageV.toFixed(2)} V (floor ${effective.brownoutFloorV.toFixed(2)} V). Torque removed.`,
        });
      } else if (effective.flags.weakSupply) {
        warnings.push({
          code: "ROBOT_WEAK_SUPPLY",
          severity: "warning",
          jointId: joint.id,
          componentId: actuator.componentId,
          deviceKind: steeringKind,
          message: `${joint.name}: weak supply ${effective.supplyVoltageV.toFixed(2)} V (needs ${spec.minVoltageV} V). Torque and speed reduced to ${(effective.torqueScale * 100).toFixed(0)}%.`,
        });
      }
      if (effective.flags.overCurrent) {
        warnings.push({
          code: "ROBOT_SERVO_OVERCURRENT",
          severity: "warning",
          jointId: joint.id,
          componentId: actuator.componentId,
          deviceKind: steeringKind,
          message: `${joint.name}: ${driveLabel} over-current ${effective.currentA.toFixed(2)} A (stall rated ${spec.stallCurrentA.toFixed(2)} A).`,
        });
      }
      if (effective.flags.stalled) {
        warnings.push({
          code: "ROBOT_SERVO_STALL",
          severity: "warning",
          jointId: joint.id,
          componentId: actuator.componentId,
          deviceKind: steeringKind,
          message: `${joint.name}: ${driveLabel} stalled for ${stallDurationSec.toFixed(2)} s at ${Math.abs(torqueNm).toFixed(2)} N·m and ${effective.currentA.toFixed(2)} A.`,
        });
      }
    }
  }

  // Gripper servos: physical jaw force maps back to servo torque through the
  // rack-and-pinion lever arm, so pinching an object/base/floor draws stall
  // current and feeds the same brownout/over-current/circuit-load pipeline.
  for (const link of robot.links) {
    link.parts.forEach((part, partIndex) => {
      if (part.kind !== "gripper" || !part.actuator) return;
      const key = gripperActuatorKey(link.id, partIndex);
      const actuator = part.actuator;
      const spec = resolveServoSpec(actuator.servoModel ?? "generic", {});
      const supply = input.supplies[key] ?? { available: false, voltageV: 0 };
      const sample = telemetry?.grippers?.[key];
      const enabled = sample ? (sample.enabled ?? true) : true;
      const openFraction = clamp(sample?.openFraction ?? 1, 0, 1);
      const targetFraction = clamp(sample?.targetFraction ?? 1, 0, 1);
      const jawForceN = finiteOr(sample?.jawForceN, 0);
      const torqueNm = Math.abs(jawForceN) * GRIPPER_JAW_LEVER_ARM_M;
      const previousSample = previousGripperSamples[key];
      const dt = previousSample ? timeSec - previousSample.timeSec : 0;
      const angularVelocityRadPerSec = previousSample && dt > 1e-6
        ? ((openFraction - previousSample.openFraction) * Math.PI) / dt
        : 0;
      tracker.gripperSamples[key] = { timeSec, openFraction };
      const available = supply.available && enabled;
      const raw = evaluateServoElectrical({
        spec,
        supplyAvailable: supply.available,
        supplyVoltageV: supply.voltageV,
        enabled,
        targetErrorDeg: Math.abs(targetFraction - openFraction) * 180,
        torqueNm,
        angularVelocityRadPerSec,
      });
      let effective = raw;
      let stallDurationSec = 0;
      if (available) {
        let brownoutUntil = previousBrownout[key];
        if (raw.flags.brownout) {
          brownoutUntil = Math.max(brownoutUntil ?? timeSec, timeSec + SERVO_ELECTRICAL_DEFAULTS.brownoutHoldoffSec);
        }
        const latched = brownoutUntil !== undefined && brownoutUntil > timeSec + 1e-9;
        if (latched) {
          effective = {
            ...raw,
            status: "brownout",
            flags: { ...raw.flags, weakSupply: raw.flags.weakSupply, brownout: true, overCurrent: false, stalled: false, stallCandidate: false },
            torqueScale: 0,
            speedScale: 0,
            availableTorqueNm: 0,
            availableSpeedDegPerSec: 0,
            torqueLoadFraction: 0,
            speedFraction: 0,
            currentA: 0,
          };
          tracker.brownoutUntilSec[key] = brownoutUntil!;
        }
        const stallCandidate = available && effective.torqueScale > 0 && effective.flags.stallCandidate;
        if (stallCandidate) {
          const since = previousStall[key] ?? timeSec;
          stallDurationSec = Math.max(0, timeSec - since);
          tracker.stallSinceSec[key] = since;
          effective = { ...effective, stallDurationSec };
          if (stallDurationSec >= SERVO_ELECTRICAL_DEFAULTS.stallDurationSec - 1e-9) {
            effective = { ...effective, status: "stalled", flags: { ...effective.flags, stalled: true } };
          }
        }
      }
      const label = `${link.name} gripper`;
      const reading: RobotElectricalReading = {
        ...effective,
        jointId: key,
        jointName: label,
        componentId: actuator.componentId,
        servoModel: spec.baseModel,
        spec,
        targetDeg: targetFraction * 180,
        angleDeg: openFraction * 180,
        torqueNm,
        angularVelocityRadPerSec,
        enabled,
        deviceKind: "gripper",
        gripperKey: key,
        jawForceN,
      };
      readings[key] = reading;
      loads.push({
        componentId: actuator.componentId,
        currentA: effective.currentA,
        status: effective.status,
        stalled: effective.flags.stalled,
        overCurrent: effective.flags.overCurrent,
        brownout: effective.flags.brownout,
        weakSupply: effective.flags.weakSupply,
        availableTorqueNm: effective.availableTorqueNm,
      });
      if (available) {
        totalCurrentA += effective.currentA;
        minSupplyVoltageV = minSupplyVoltageV === null
          ? effective.supplyVoltageV
          : Math.min(minSupplyVoltageV, effective.supplyVoltageV);
        if (effective.flags.brownout) {
          warnings.push({
            code: "ROBOT_GRIPPER_BROWNOUT",
            severity: "warning",
            jointId: key,
            componentId: actuator.componentId,
            deviceKind: "gripper",
            gripperKey: key,
            message: `${label}: brownout at ${effective.supplyVoltageV.toFixed(2)} V (floor ${effective.brownoutFloorV.toFixed(2)} V). Jaw torque removed.`,
          });
        } else if (effective.flags.weakSupply) {
          warnings.push({
            code: "ROBOT_GRIPPER_WEAK_SUPPLY",
            severity: "warning",
            jointId: key,
            componentId: actuator.componentId,
            deviceKind: "gripper",
            gripperKey: key,
            message: `${label}: weak supply ${effective.supplyVoltageV.toFixed(2)} V (needs ${spec.minVoltageV} V). Jaw force reduced to ${(effective.torqueScale * 100).toFixed(0)}%.`,
          });
        }
        if (effective.flags.overCurrent) {
          warnings.push({
            code: "ROBOT_GRIPPER_OVERCURRENT",
            severity: "warning",
            jointId: key,
            componentId: actuator.componentId,
            deviceKind: "gripper",
            gripperKey: key,
            message: `${label}: over-current ${effective.currentA.toFixed(2)} A at ${jawForceN.toFixed(2)} N jaw force (stall rated ${spec.stallCurrentA.toFixed(2)} A).`,
          });
        }
        if (effective.flags.stalled) {
          warnings.push({
            code: "ROBOT_GRIPPER_STALL",
            severity: "warning",
            jointId: key,
            componentId: actuator.componentId,
            deviceKind: "gripper",
            gripperKey: key,
            message: `${label}: stalled for ${stallDurationSec.toFixed(2)} s holding ${jawForceN.toFixed(2)} N at ${effective.currentA.toFixed(2)} A.`,
          });
        }
      }
    });
  }

  return {
    readings,
    loads,
    motorLoads,
    warnings,
    totalCurrentA,
    minSupplyVoltageV,
    tracker,
  };
}
