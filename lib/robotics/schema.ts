import { isMaterialId, type MaterialId } from "./materials.ts";
import { mat3FromEulerDeg } from "./math.ts";
import { MESH_LIMITS, validateMeshAsset, type RobotMeshAsset } from "./mesh.ts";
import type { ServoModelId } from "./servos.ts";
import { linkAabb } from "./parts.ts";

/** Version of the stored RoboticsProject data model. */
export const ROBOTICS_SCHEMA_VERSION = 1 as const;

export const ROBOTICS_LIMITS = {
  maxLinks: 30,
  maxJoints: 24,
  maxPartsPerLink: 24,
  maxTotalParts: 200,
  maxProps: 24,
  maxConstraints: 32,
  maxPropMassKg: 10,
  maxNameLength: 120,
  maxLinkNameLength: 80,
  maxJointNameLength: 80,
  maxIdLength: 48,
  maxComponentIdLength: 64,
  minPartDimension: 0.0005,
  maxPartDimension: 1.5,
  maxCoordinateMeters: 5,
  maxPartRotationDeg: 720,
  minAxisLength: 1e-6,
  maxAxisLength: 1000,
  minLimitDeg: -360,
  maxLimitDeg: 360,
  maxLimitSpanDeg: 360,
  maxLinearTravelMeters: 5,
  maxOffsetDeg: 720,
  groundToleranceMeters: 0.005,
  minMassKg: 0.00001,
  maxMassKg: 50,
  minInertiaKgM2: 1e-9,
  maxInertiaKgM2: 10,
  maxFriction: 5,
  maxDamping: 100,
  maxArmature: 1,
  maxFrictionLoss: 50,
  maxTorqueNm: 100,
  maxSpeedDegPerSec: 3600,
} as const;

/** Meters, right-handed, +Z up. */
export type Vec3 = [number, number, number];

export type Vec3Tuple = Vec3;

export const ROBOT_PART_KINDS = [
  "plate",
  "disc",
  "link",
  "bracket",
  "gripper",
  "fastener",
  "wheel",
  "rod",
  "rail",
  "mesh",
] as const;

export type RobotPartKind = (typeof ROBOT_PART_KINDS)[number];
export type PlateHolePattern = "none" | "corners" | "grid" | "slot";
export type DiscHolePattern = "none" | "boltCircle" | "center";
export type BracketStyle = "u" | "l" | "pan-tilt";
export type FastenerStyle = "screw" | "standoff" | "foot";
export type WheelTread = "street" | "offroad";
export type WheelHub = "none" | "standard";

interface RobotPartBase {
  /** Part origin in the link-local frame (meters). */
  origin?: Vec3;
  /** Fixed-axis XYZ Euler rotation in degrees: R = Rz * Ry * Rx. */
  rotationDeg?: Vec3;
  material?: MaterialId;
}

export type RobotPart = RobotPartBase &
  (
    | {
        kind: "plate";
        /** Full extents [x, y, z] in meters. */
        size: Vec3;
        cornerRadius?: number;
        holes?: PlateHolePattern;
      }
    | {
        kind: "disc";
        radius: number;
        thickness?: number;
        teeth?: boolean;
        holes?: DiscHolePattern;
      }
    | {
        kind: "link";
        /** Length along +Z from z=0 to z=length. */
        length: number;
        /** Beam breadth along X (in the arm swing plane for Y-axis pitch joints). */
        width?: number;
        /** Beam thickness along Y (along the pivot axis for Y-axis pitch joints). */
        thickness?: number;
        lighteningHoles?: boolean;
      }
    | {
        kind: "bracket";
        style: BracketStyle;
        width?: number;
        height?: number;
        depth?: number;
        thickness?: number;
      }
    | {
        kind: "gripper";
        fingerLength?: number;
        width?: number;
        /** Maximum jaw gap when fully open, in meters. */
        opening?: number;
        /** Optional circuit servo that opens/closes the jaws. Omit for fixed jaws. */
        actuator?: RobotGripperActuator;
      }
    | {
        kind: "fastener";
        style: FastenerStyle;
        length?: number;
        radius?: number;
      }
    | {
        kind: "wheel";
        /** Tyre outer radius in meters. Wheel spins about the link-local X axis. */
        radius: number;
        width?: number;
        tread?: WheelTread;
        hub?: WheelHub;
      }
    | {
        kind: "rod";
        /** Rod extends +Z from z=0 to z=length, centered on the part origin in X/Y. */
        length: number;
        radius?: number;
      }
    | {
        kind: "rail";
        /** Linear guide extends +Z from z=0 to z=length. */
        length: number;
        width?: number;
        height?: number;
      }
    | {
        kind: "mesh";
        /** Reference into project.meshAssets (imported STL/OBJ/GLB/STEP triangle mesh). */
        assetId: string;
        /** Uniform visual/physical scale applied to the asset (default 1). */
        scale?: number;
        /** Conservative box fallback proxy extents in asset units * scale. */
        proxySize: Vec3;
        /** Box fallback proxy center in part-local frame (default 0,0,0). */
        proxyCenter?: Vec3;
        /** Optional mass override in kg; otherwise derived from material density x convex-hull volume. */
        massKg?: number;
      }
  );

export interface RobotLink {
  id: string;
  name: string;
  parts: RobotPart[];
  /** Optional total mass override in kg. Otherwise derived from parts + material density. */
  massKg?: number;
  /** Optional center-of-mass override in the link-local frame (meters). */
  centerOfMass?: Vec3;
  /** Optional diagonal inertia override about the center of mass in link-frame axes (kg·m²). */
  inertiaDiagonalKgM2?: Vec3;
  /** Optional sliding friction override for the link's collision geometry. */
  friction?: number;
}

export interface RobotJointLimits {
  minDeg: number;
  maxDeg: number;
}

export interface RobotJointActuator {
  /** Circuit component id of the actuator driving this joint. */
  componentId: string;
  /** Actuator kind: servo (default), dcMotor (H-bridge driven), or stepper (step/dir or phase driver). */
  drive?: "servo" | "dcMotor" | "stepper";
  direction: 1 | -1;
  /** Joint angle contribution at servo angle 0: jointDeg = offsetDeg + direction * servoDeg. */
  offsetDeg: number;
  /** Prismatic joints: travel in meters per degree of servo command (default 0.001). */
  metersPerDeg?: number;
  /** Prismatic joints: position in meters at servo angle 0 (default homeMeters - direction * 90 * metersPerDeg). */
  offsetMeters?: number;
  servoModel?: ServoModelId;
  /** Optional torque override in N·m (otherwise servoModel's nominal value). */
  maxTorqueNm?: number;
  /** Optional no-load speed override in deg/s. */
  maxSpeedDegPerSec?: number;
}

/** Servo binding for a mechanical gripper's open/close jaws. */
export interface RobotGripperActuator {
  /** Circuit component id of the servo driving the jaws. */
  componentId: string;
  servoModel?: ServoModelId;
  /** Servo command angle (0-180) that fully closes the jaws. Default 0. */
  closedAngleDeg?: number;
  /** Servo command angle (0-180) that fully opens the jaws. Default 180. */
  openAngleDeg?: number;
}

export const DEFAULT_GRIPPER_CLOSED_ANGLE_DEG = 0;
export const DEFAULT_GRIPPER_OPEN_ANGLE_DEG = 180;

/** Stable actuator id for a gripper part in link-local part order. */
export function gripperActuatorKey(linkId: string, partIndex: number): string {
  return `gripper_${linkId}_${partIndex}`;
}

/** Map a servo command angle to a 0..1 jaw opening fraction. */
export function resolveGripperOpenFraction(
  actuator: Pick<RobotGripperActuator, "closedAngleDeg" | "openAngleDeg">,
  servoAngleDeg: number,
): number {
  const closed = actuator.closedAngleDeg ?? DEFAULT_GRIPPER_CLOSED_ANGLE_DEG;
  const open = actuator.openAngleDeg ?? DEFAULT_GRIPPER_OPEN_ANGLE_DEG;
  const span = open - closed;
  if (!Number.isFinite(span) || Math.abs(span) < 1e-6) return 0;
  return Math.min(1, Math.max(0, (servoAngleDeg - closed) / span));
}

export type RobotJointType = "revolute" | "continuous" | "prismatic";

export interface RobotJointLimits {
  minDeg: number;
  maxDeg: number;
}

export interface RobotPrismaticLimits {
  minMeters: number;
  maxMeters: number;
}

interface RobotJointBase {
  id: string;
  name: string;
  parentLinkId: string;
  childLinkId: string;
  /** Joint anchor in the parent link frame (meters). */
  origin: Vec3;
  /** Rotation/slide axis in the parent link frame (normalized by the compiler). */
  axis: Vec3;
  damping?: number;
  armature?: number;
  frictionLoss?: number;
  actuator?: RobotJointActuator;
}

export interface RobotRevoluteJoint extends RobotJointBase {
  type: "revolute";
  limits: RobotJointLimits;
  /** Home angle in degrees; must lie within limits. */
  homeDeg: number;
}

export interface RobotContinuousJoint extends RobotJointBase {
  type: "continuous";
  /** Home angle in degrees (unbounded rotation; no limits). */
  homeDeg: number;
}

export interface RobotPrismaticJoint extends RobotJointBase {
  type: "prismatic";
  limits: RobotPrismaticLimits;
  /** Home position in meters; must lie within limits. */
  homeMeters: number;
}

export type RobotJoint = RobotRevoluteJoint | RobotContinuousJoint | RobotPrismaticJoint;

/** Native home value: degrees for angular joints, meters for prismatic joints. */
export function jointHomeValue(joint: RobotJoint): number {
  return joint.type === "prismatic" ? joint.homeMeters : joint.homeDeg;
}

/** Native limits: degrees for revolute, meters for prismatic, null for continuous. */
export function jointLimits(joint: RobotJoint): { min: number; max: number } | null {
  if (joint.type === "continuous") return null;
  return joint.type === "prismatic"
    ? { min: joint.limits.minMeters, max: joint.limits.maxMeters }
    : { min: joint.limits.minDeg, max: joint.limits.maxDeg };
}

/** Prismatic actuator linear mapping: positionMeters = offsetMeters + direction * servoDeg * metersPerDeg. */
export function prismaticActuatorMapping(
  actuator: RobotJointActuator,
  homeMeters: number,
): { metersPerDeg: number; offsetMeters: number } {
  const metersPerDeg = actuator.metersPerDeg ?? 0.001;
  return {
    metersPerDeg,
    offsetMeters: actuator.offsetMeters ?? homeMeters - actuator.direction * 90 * metersPerDeg,
  };
}

/** Maps a physical joint angle to a circuit angle sensor (e.g. AS5600). */
export interface RobotSensorBinding {
  /** Circuit component id of the angle sensor. */
  componentId: string;
  /** Robot joint whose physical angle drives the sensor. */
  jointId: string;
}

export type RobotPropShape = "box" | "cylinder" | "sphere";

/**
 * Free (or fixed) world object for grasp tests and obstacles. Props live in
 * world coordinates and are not part of the robot link tree.
 */
export interface RobotProp {
  id: string;
  shape: RobotPropShape;
  /** Box full extents [x, y, z] in meters. */
  size?: Vec3;
  /** Sphere/cylinder radius in meters. */
  radius?: number;
  /** Cylinder height in meters (local +Z axis). */
  height?: number;
  /** Center of the prop in world coordinates at reset (meters). */
  position: Vec3;
  /** World-frame rotation in degrees: R = Rz * Ry * Rx. */
  rotationDeg?: Vec3;
  /** Optional mass override in kg; otherwise derived from material density. */
  massKg?: number;
  /** Optional sliding friction override (default 0.6). */
  friction?: number;
  /** Fixed obstacles (walls, tables) are welded to the world instead of free bodies. */
  fixed?: boolean;
  material?: MaterialId;
}

export const PROP_DEFAULTS = {
  material: "plastic" as MaterialId,
  friction: 0.6,
  densityKgM3: 1150,
} as const;

export type RobotConstraintType = "connect" | "ball" | "hinge" | "gear";

interface RobotConstraintBase {
  id: string;
}

/** Point coincidence between two links (ball joint / spherical closure). */
export interface RobotPointConstraint extends RobotConstraintBase {
  type: "connect" | "ball";
  linkA: string;
  linkB: string;
  /** Anchor point in linkA local frame. */
  anchorA: Vec3;
  /** Matching anchor point in linkB local frame at the home pose. */
  anchorB: Vec3;
}

/** Revolute closure (pin joint) between two links at a shared axis. */
export interface RobotHingeConstraint extends RobotConstraintBase {
  type: "hinge";
  linkA: string;
  linkB: string;
  anchorA: Vec3;
  anchorB: Vec3;
  /** Pin axis direction in linkA local frame at the home pose. */
  axis: Vec3;
}

/** Linear coupling between two joints: qB = offset + ratio * qA (native units). */
export interface RobotGearConstraint extends RobotConstraintBase {
  type: "gear";
  jointA: string;
  jointB: string;
  /** Native-unit ratio: degrees/degrees for angular joints, meters/meters for prismatic. */
  ratio: number;
  /** Native-unit offset (degrees for angular joints, meters for prismatic). */
  offset?: number;
}

export type RobotConstraint = RobotPointConstraint | RobotHingeConstraint | RobotGearConstraint;

export interface RoboticsProject {
  schemaVersion: typeof ROBOTICS_SCHEMA_VERSION;
  name: string;
  links: RobotLink[];
  joints: RobotJoint[];
  /** Optional closed-loop feedback sensors bound to robot joints. */
  sensors?: RobotSensorBinding[];
  /** Mobile robots have a free-floating root body (wheels/chassis move in world space). */
  mobile?: boolean;
  /** Optional world props (blocks, spheres, cylinders, fixed obstacles). */
  props?: RobotProp[];
  /** Optional declarative closure/coupling constraints between links or joints. */
  constraints?: RobotConstraint[];
  /** Imported mesh assets referenced by "mesh" parts. */
  meshAssets?: Record<string, RobotMeshAsset>;
}

export type RoboticsValidationIssueCode =
  | "invalid_type"
  | "required"
  | "invalid_value"
  | "unsupported_version";

export interface RoboticsValidationIssue {
  code: RoboticsValidationIssueCode;
  path: string;
  message: string;
  received?: unknown;
}

export type RoboticsParseResult =
  | { success: true; data: RoboticsProject }
  | { success: false; issues: RoboticsValidationIssue[] };

export class RoboticsValidationError extends Error {
  readonly issues: RoboticsValidationIssue[];

  constructor(issues: RoboticsValidationIssue[]) {
    super(
      `Invalid robotics project: ${issues
        .map((issue) => `${issue.path}: ${issue.message}`)
        .join("; ")}`,
    );
    this.name = "RoboticsValidationError";
    this.issues = issues;
  }
}

const SLUG_PATTERN = /^[a-z][a-z0-9_]*$/;
const COMPONENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function addIssue(
  issues: RoboticsValidationIssue[],
  code: RoboticsValidationIssueCode,
  path: string,
  message: string,
  received?: unknown,
): void {
  issues.push({ code, path, message, received });
}

function checkAllowedKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  issues: RoboticsValidationIssue[],
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!allowedSet.has(key)) {
      addIssue(issues, "invalid_value", `${path}.${key}`, `Unknown field "${key}".`, record[key]);
    }
  }
}

function readRequiredString(
  record: Record<string, unknown>,
  key: string,
  path: string,
  issues: RoboticsValidationIssue[],
  options: { maxLength: number; pattern?: RegExp; patternLabel?: string },
): string | undefined {
  const value = record[key];
  const fieldPath = `${path}.${key}`;
  if (typeof value !== "string") {
    addIssue(
      issues,
      value === undefined ? "required" : "invalid_type",
      fieldPath,
      "Expected a string.",
      value,
    );
    return undefined;
  }
  if (value.trim().length === 0) {
    addIssue(issues, "invalid_value", fieldPath, "Expected a non-empty string.", value);
    return undefined;
  }
  if (value.length > options.maxLength) {
    addIssue(issues, "invalid_value", fieldPath, `Expected at most ${options.maxLength} characters.`, value);
    return undefined;
  }
  if (options.pattern && !options.pattern.test(value)) {
    addIssue(
      issues,
      "invalid_value",
      fieldPath,
      options.patternLabel ?? "Invalid identifier format.",
      value,
    );
    return undefined;
  }
  return value;
}

function readOptionalFinite(
  record: Record<string, unknown>,
  key: string,
  path: string,
  issues: RoboticsValidationIssue[],
  bounds?: { min?: number; max?: number; exclusiveMin?: boolean },
): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  const fieldPath = `${path}.${key}`;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    addIssue(issues, "invalid_type", fieldPath, "Expected a finite number.", value);
    return undefined;
  }
  const min = bounds?.min;
  const exclusiveMin = bounds?.exclusiveMin === true;
  if (exclusiveMin ? value <= (min ?? 0) : value < (min ?? -Infinity)) {
    addIssue(
      issues,
      "invalid_value",
      fieldPath,
      exclusiveMin
        ? `Expected a number greater than ${min ?? 0}.`
        : `Expected a number at least ${min ?? -Infinity}.`,
      value,
    );
    return undefined;
  }
  if (bounds?.max !== undefined && value > bounds.max) {
    addIssue(issues, "invalid_value", fieldPath, `Expected a number at most ${bounds.max}.`, value);
    return undefined;
  }
  return value;
}

function readRequiredFinite(
  record: Record<string, unknown>,
  key: string,
  path: string,
  issues: RoboticsValidationIssue[],
  bounds?: { min?: number; max?: number; exclusiveMin?: boolean },
): number | undefined {
  if (record[key] === undefined) {
    addIssue(issues, "required", `${path}.${key}`, "Expected a finite number.");
    return undefined;
  }
  return readOptionalFinite(record, key, path, issues, bounds);
}

function readOptionalBoolean(
  record: Record<string, unknown>,
  key: string,
  path: string,
  issues: RoboticsValidationIssue[],
): boolean | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    addIssue(issues, "invalid_type", `${path}.${key}`, "Expected a boolean.", value);
    return undefined;
  }
  return value;
}

function readVec3(
  value: unknown,
  path: string,
  issues: RoboticsValidationIssue[],
  options: {
    required?: boolean;
    min?: number;
    max?: number;
    exclusiveMin?: boolean;
    nonZero?: boolean;
  } = {},
): Vec3 | undefined {
  if (value === undefined) {
    if (options.required) addIssue(issues, "required", path, "Expected [x, y, z] numbers.");
    return undefined;
  }
  if (!Array.isArray(value) || value.length !== 3) {
    addIssue(issues, "invalid_type", path, "Expected [x, y, z] numbers.", value);
    return undefined;
  }
  const result: Vec3 = [0, 0, 0];
  let ok = true;
  for (let index = 0; index < 3; index += 1) {
    const component = value[index];
    if (typeof component !== "number" || !Number.isFinite(component)) {
      addIssue(issues, "invalid_type", `${path}[${index}]`, "Expected a finite number.", component);
      ok = false;
      continue;
    }
    if (options.exclusiveMin ? component <= (options.min ?? 0) : component < (options.min ?? -Infinity)) {
      addIssue(
        issues,
        "invalid_value",
        `${path}[${index}]`,
        `Expected a number greater than ${options.min ?? 0}.`,
        component,
      );
      ok = false;
    }
    if (options.max !== undefined && component > options.max) {
      addIssue(issues, "invalid_value", `${path}[${index}]`, `Expected a number at most ${options.max}.`, component);
      ok = false;
    }
    result[index] = component;
  }
  if (ok && options.nonZero) {
    const norm = Math.hypot(result[0], result[1], result[2]);
    if (norm < ROBOTICS_LIMITS.minAxisLength || norm > ROBOTICS_LIMITS.maxAxisLength) {
      addIssue(
        issues,
        "invalid_value",
        path,
        `Axis length must be between ${ROBOTICS_LIMITS.minAxisLength} and ${ROBOTICS_LIMITS.maxAxisLength}.`,
        value,
      );
      return undefined;
    }
  }
  return ok ? result : undefined;
}

function readOptionalEnum<T extends string>(
  record: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  path: string,
  issues: RoboticsValidationIssue[],
): T | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    addIssue(
      issues,
      "invalid_value",
      `${path}.${key}`,
      `Expected one of: ${allowed.join(", ")}.`,
      value,
    );
    return undefined;
  }
  return value as T;
}

function readRequiredEnum<T extends string>(
  record: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  path: string,
  issues: RoboticsValidationIssue[],
): T | undefined {
  if (record[key] === undefined) {
    addIssue(issues, "required", `${path}.${key}`, `Expected one of: ${allowed.join(", ")}.`);
    return undefined;
  }
  return readOptionalEnum(record, key, allowed, path, issues);
}

function validateGripperActuator(
  value: unknown,
  path: string,
  issues: RoboticsValidationIssue[],
): void {
  if (!isRecord(value)) {
    addIssue(issues, "invalid_type", path, "Expected a gripper actuator binding object.", value);
    return;
  }
  checkAllowedKeys(value, ["componentId", "servoModel", "closedAngleDeg", "openAngleDeg"], path, issues);
  readRequiredString(value, "componentId", path, issues, {
    maxLength: ROBOTICS_LIMITS.maxComponentIdLength,
    pattern: COMPONENT_ID_PATTERN,
    patternLabel: "componentId must use letters, digits, _ or -.",
  });
  readOptionalEnum(value, "servoModel", ["sg90", "mg996r", "generic"] as const, path, issues);
  const closed = readOptionalFinite(value, "closedAngleDeg", path, issues, { min: 0, max: 180 });
  const open = readOptionalFinite(value, "openAngleDeg", path, issues, { min: 0, max: 180 });
  if (
    closed !== undefined
    && open !== undefined
    && Math.abs(open - closed) < 1
  ) {
    addIssue(
      issues,
      "invalid_value",
      `${path}.openAngleDeg`,
      "openAngleDeg must differ from closedAngleDeg by at least 1 degree.",
      value.openAngleDeg,
    );
  }
}

function validatePart(
  value: unknown,
  path: string,
  issues: RoboticsValidationIssue[],
): void {
  if (!isRecord(value)) {
    addIssue(issues, "invalid_type", path, "Expected a robot part object.", value);
    return;
  }
  const kind = readRequiredEnum(value, "kind", ROBOT_PART_KINDS, path, issues);
  const baseKeys = ["kind", "origin", "rotationDeg", "material"] as const;
  const kindKeys: Record<RobotPartKind, readonly string[]> = {
    plate: ["size", "cornerRadius", "holes"],
    disc: ["radius", "thickness", "teeth", "holes"],
    link: ["length", "width", "thickness", "lighteningHoles"],
    bracket: ["style", "width", "height", "depth", "thickness"],
    gripper: ["fingerLength", "width", "opening", "actuator"],
    fastener: ["style", "length", "radius"],
    wheel: ["radius", "width", "tread", "hub"],
    rod: ["length", "radius"],
    rail: ["length", "width", "height"],
    mesh: ["assetId", "scale", "proxySize", "proxyCenter", "massKg"],
  };
  if (kind) checkAllowedKeys(value, [...baseKeys, ...kindKeys[kind]], path, issues);

  readVec3(value.origin, `${path}.origin`, issues, {
    min: -ROBOTICS_LIMITS.maxCoordinateMeters,
    max: ROBOTICS_LIMITS.maxCoordinateMeters,
  });
  readVec3(value.rotationDeg, `${path}.rotationDeg`, issues, {
    min: -ROBOTICS_LIMITS.maxPartRotationDeg,
    max: ROBOTICS_LIMITS.maxPartRotationDeg,
  });
  if (value.material !== undefined && !isMaterialId(value.material)) {
    addIssue(
      issues,
      "invalid_value",
      `${path}.material`,
      "Expected a known material id.",
      value.material,
    );
  }
  if (!kind) return;

  const dimension = {
    exclusiveMin: true,
    min: ROBOTICS_LIMITS.minPartDimension,
    max: ROBOTICS_LIMITS.maxPartDimension,
  } as const;

  switch (kind) {
    case "plate": {
      const size = readVec3(value.size, `${path}.size`, issues, { ...dimension, required: true });
      if (value.cornerRadius !== undefined) {
        // Corner rounding applies to the extruded XY outline, not plate thickness.
        const maxRadius = size
          ? Math.min(size[0], size[1]) / 2
          : ROBOTICS_LIMITS.maxPartDimension / 2;
        readOptionalFinite(value, "cornerRadius", path, issues, { min: 0, max: maxRadius });
      }
      readOptionalEnum(value, "holes", ["none", "corners", "grid", "slot"] as const, path, issues);
      break;
    }
    case "disc": {
      readRequiredFinite(value, "radius", path, issues, dimension);
      readOptionalFinite(value, "thickness", path, issues, dimension);
      readOptionalBoolean(value, "teeth", path, issues);
      readOptionalEnum(value, "holes", ["none", "boltCircle", "center"] as const, path, issues);
      break;
    }
    case "link": {
      readRequiredFinite(value, "length", path, issues, dimension);
      readOptionalFinite(value, "width", path, issues, dimension);
      readOptionalFinite(value, "thickness", path, issues, dimension);
      readOptionalBoolean(value, "lighteningHoles", path, issues);
      break;
    }
    case "bracket": {
      readRequiredEnum(value, "style", ["u", "l", "pan-tilt"] as const, path, issues);
      readOptionalFinite(value, "width", path, issues, dimension);
      readOptionalFinite(value, "height", path, issues, dimension);
      readOptionalFinite(value, "depth", path, issues, dimension);
      readOptionalFinite(value, "thickness", path, issues, dimension);
      break;
    }
    case "gripper": {
      readOptionalFinite(value, "fingerLength", path, issues, dimension);
      readOptionalFinite(value, "width", path, issues, dimension);
      readOptionalFinite(value, "opening", path, issues, {
        min: 0,
        max: ROBOTICS_LIMITS.maxPartDimension,
      });
      if (value.actuator !== undefined) validateGripperActuator(value.actuator, `${path}.actuator`, issues);
      break;
    }
    case "fastener": {
      readRequiredEnum(value, "style", ["screw", "standoff", "foot"] as const, path, issues);
      readOptionalFinite(value, "length", path, issues, {
        min: 0.0001,
        max: ROBOTICS_LIMITS.maxPartDimension,
        exclusiveMin: true,
      });
      readOptionalFinite(value, "radius", path, issues, {
        min: 0.0001,
        max: ROBOTICS_LIMITS.maxPartDimension,
        exclusiveMin: true,
      });
      break;
    }
    case "wheel": {
      readRequiredFinite(value, "radius", path, issues, dimension);
      readOptionalFinite(value, "width", path, issues, dimension);
      readOptionalEnum(value, "tread", ["street", "offroad"] as const, path, issues);
      readOptionalEnum(value, "hub", ["none", "standard"] as const, path, issues);
      break;
    }
    case "rod": {
      readRequiredFinite(value, "length", path, issues, dimension);
      readOptionalFinite(value, "radius", path, issues, dimension);
      break;
    }
    case "rail": {
      readRequiredFinite(value, "length", path, issues, dimension);
      readOptionalFinite(value, "width", path, issues, dimension);
      readOptionalFinite(value, "height", path, issues, dimension);
      break;
    }
    case "mesh": {
      readRequiredString(value, "assetId", path, issues, {
        maxLength: ROBOTICS_LIMITS.maxIdLength,
        pattern: SLUG_PATTERN,
        patternLabel: "assetId must be a lowercase slug.",
      });
      readOptionalFinite(value, "scale", path, issues, { exclusiveMin: true, min: 0.0001, max: 100 });
      readVec3(value.proxySize, `${path}.proxySize`, issues, { ...dimension, required: true });
      readVec3(value.proxyCenter, `${path}.proxyCenter`, issues, {
        min: -ROBOTICS_LIMITS.maxCoordinateMeters,
        max: ROBOTICS_LIMITS.maxCoordinateMeters,
      });
      readOptionalFinite(value, "massKg", path, issues, {
        exclusiveMin: true,
        min: ROBOTICS_LIMITS.minMassKg,
        max: ROBOTICS_LIMITS.maxMassKg,
      });
      break;
    }
  }
}

function validateLink(
  value: unknown,
  path: string,
  issues: RoboticsValidationIssue[],
): void {
  if (!isRecord(value)) {
    addIssue(issues, "invalid_type", path, "Expected a robot link object.", value);
    return;
  }
  checkAllowedKeys(
    value,
    ["id", "name", "parts", "massKg", "centerOfMass", "inertiaDiagonalKgM2", "friction"],
    path,
    issues,
  );
  readRequiredString(value, "id", path, issues, {
    maxLength: ROBOTICS_LIMITS.maxIdLength,
    pattern: SLUG_PATTERN,
    patternLabel: "Link id must be a lowercase slug (a-z, 0-9, _).",
  });
  readRequiredString(value, "name", path, issues, { maxLength: ROBOTICS_LIMITS.maxLinkNameLength });
  if (!Array.isArray(value.parts)) {
    addIssue(
      issues,
      value.parts === undefined ? "required" : "invalid_type",
      `${path}.parts`,
      "Expected an array of mechanical parts.",
      value.parts,
    );
  } else if (value.parts.length < 1 || value.parts.length > ROBOTICS_LIMITS.maxPartsPerLink) {
    addIssue(
      issues,
      "invalid_value",
      `${path}.parts`,
      `Expected between 1 and ${ROBOTICS_LIMITS.maxPartsPerLink} parts.`,
      value.parts.length,
    );
  } else {
    value.parts.forEach((part, index) => validatePart(part, `${path}.parts[${index}]`, issues));
  }
  readOptionalFinite(value, "massKg", path, issues, {
    min: ROBOTICS_LIMITS.minMassKg,
    max: ROBOTICS_LIMITS.maxMassKg,
    exclusiveMin: true,
  });
  readVec3(value.centerOfMass, `${path}.centerOfMass`, issues, {
    min: -ROBOTICS_LIMITS.maxCoordinateMeters,
    max: ROBOTICS_LIMITS.maxCoordinateMeters,
  });
  readVec3(value.inertiaDiagonalKgM2, `${path}.inertiaDiagonalKgM2`, issues, {
    min: ROBOTICS_LIMITS.minInertiaKgM2,
    max: ROBOTICS_LIMITS.maxInertiaKgM2,
    exclusiveMin: true,
  });
  readOptionalFinite(value, "friction", path, issues, { min: 0, max: ROBOTICS_LIMITS.maxFriction });
}

function validateActuator(
  value: unknown,
  path: string,
  issues: RoboticsValidationIssue[],
): void {
  if (!isRecord(value)) {
    addIssue(issues, "invalid_type", path, "Expected an actuator binding object.", value);
    return;
  }
  checkAllowedKeys(
    value,
    ["componentId", "drive", "direction", "offsetDeg", "servoModel", "maxTorqueNm", "maxSpeedDegPerSec", "metersPerDeg", "offsetMeters"],
    path,
    issues,
  );
  readOptionalEnum(value, "drive", ["servo", "dcMotor", "stepper"] as const, path, issues);
  readRequiredString(value, "componentId", path, issues, {
    maxLength: ROBOTICS_LIMITS.maxComponentIdLength,
    pattern: COMPONENT_ID_PATTERN,
    patternLabel: "componentId must use letters, digits, _ or -.",
  });
  if (value.direction !== 1 && value.direction !== -1) {
    addIssue(
      issues,
      value.direction === undefined ? "required" : "invalid_value",
      `${path}.direction`,
      "Expected 1 or -1.",
      value.direction,
    );
  }
  readRequiredFinite(value, "offsetDeg", path, issues, {
    min: -ROBOTICS_LIMITS.maxOffsetDeg,
    max: ROBOTICS_LIMITS.maxOffsetDeg,
  });
  readOptionalEnum(value, "servoModel", ["sg90", "mg996r", "generic"] as const, path, issues);
  readOptionalFinite(value, "maxTorqueNm", path, issues, {
    min: 0,
    max: ROBOTICS_LIMITS.maxTorqueNm,
    exclusiveMin: true,
  });
  readOptionalFinite(value, "maxSpeedDegPerSec", path, issues, {
    min: 0,
    max: ROBOTICS_LIMITS.maxSpeedDegPerSec,
    exclusiveMin: true,
  });
  readOptionalFinite(value, "metersPerDeg", path, issues, {
    min: 0,
    max: 0.1,
    exclusiveMin: true,
  });
  readOptionalFinite(value, "offsetMeters", path, issues, {
    min: -ROBOTICS_LIMITS.maxLinearTravelMeters * 2,
    max: ROBOTICS_LIMITS.maxLinearTravelMeters * 2,
  });
}

function validateJoint(
  value: unknown,
  path: string,
  issues: RoboticsValidationIssue[],
): void {
  if (!isRecord(value)) {
    addIssue(issues, "invalid_type", path, "Expected a robot joint object.", value);
    return;
  }
  checkAllowedKeys(
    value,
    [
      "id",
      "name",
      "type",
      "parentLinkId",
      "childLinkId",
      "origin",
      "axis",
      "limits",
      "homeDeg",
      "homeMeters",
      "damping",
      "armature",
      "frictionLoss",
      "actuator",
    ],
    path,
    issues,
  );
  readRequiredString(value, "id", path, issues, {
    maxLength: ROBOTICS_LIMITS.maxIdLength,
    pattern: SLUG_PATTERN,
    patternLabel: "Joint id must be a lowercase slug (a-z, 0-9, _).",
  });
  readRequiredString(value, "name", path, issues, { maxLength: ROBOTICS_LIMITS.maxJointNameLength });
  const jointType = readRequiredEnum(value, "type", ["revolute", "continuous", "prismatic"] as const, path, issues);
  readRequiredString(value, "parentLinkId", path, issues, { maxLength: ROBOTICS_LIMITS.maxIdLength });
  readRequiredString(value, "childLinkId", path, issues, { maxLength: ROBOTICS_LIMITS.maxIdLength });
  readVec3(value.origin, `${path}.origin`, issues, {
    required: true,
    min: -ROBOTICS_LIMITS.maxCoordinateMeters,
    max: ROBOTICS_LIMITS.maxCoordinateMeters,
  });
  readVec3(value.axis, `${path}.axis`, issues, { required: true, nonZero: true });

  if (jointType === "prismatic") {
    let minMeters: number | undefined;
    let maxMeters: number | undefined;
    if (!isRecord(value.limits)) {
      addIssue(
        issues,
        value.limits === undefined ? "required" : "invalid_type",
        `${path}.limits`,
        "Prismatic joints need limits { minMeters, maxMeters }.",
        value.limits,
      );
    } else {
      checkAllowedKeys(value.limits, ["minMeters", "maxMeters"], `${path}.limits`, issues);
      minMeters = readRequiredFinite(value.limits, "minMeters", `${path}.limits`, issues, {
        min: -ROBOTICS_LIMITS.maxLinearTravelMeters,
        max: ROBOTICS_LIMITS.maxLinearTravelMeters,
      });
      maxMeters = readRequiredFinite(value.limits, "maxMeters", `${path}.limits`, issues, {
        min: -ROBOTICS_LIMITS.maxLinearTravelMeters,
        max: ROBOTICS_LIMITS.maxLinearTravelMeters,
      });
      if (minMeters !== undefined && maxMeters !== undefined && minMeters >= maxMeters) {
        addIssue(issues, "invalid_value", `${path}.limits`, "minMeters must be less than maxMeters.", value.limits);
        minMeters = undefined;
        maxMeters = undefined;
      }
    }
    const homeMeters = readRequiredFinite(value, "homeMeters", path, issues, {
      min: -ROBOTICS_LIMITS.maxLinearTravelMeters,
      max: ROBOTICS_LIMITS.maxLinearTravelMeters,
    });
    if (homeMeters !== undefined && minMeters !== undefined && maxMeters !== undefined) {
      if (homeMeters < minMeters - 1e-9 || homeMeters > maxMeters + 1e-9) {
        addIssue(issues, "invalid_value", `${path}.homeMeters`, "homeMeters must lie within joint limits.", homeMeters);
      }
    }
  } else {
    let minDeg: number | undefined;
    let maxDeg: number | undefined;
    if (jointType === "revolute") {
      if (!isRecord(value.limits)) {
        addIssue(
          issues,
          value.limits === undefined ? "required" : "invalid_type",
          `${path}.limits`,
          "Expected joint limits { minDeg, maxDeg }.",
          value.limits,
        );
      } else {
        checkAllowedKeys(value.limits, ["minDeg", "maxDeg"], `${path}.limits`, issues);
        minDeg = readRequiredFinite(value.limits, "minDeg", `${path}.limits`, issues, {
          min: ROBOTICS_LIMITS.minLimitDeg,
          max: ROBOTICS_LIMITS.maxLimitDeg,
        });
        maxDeg = readRequiredFinite(value.limits, "maxDeg", `${path}.limits`, issues, {
          min: ROBOTICS_LIMITS.minLimitDeg,
          max: ROBOTICS_LIMITS.maxLimitDeg,
        });
        if (minDeg !== undefined && maxDeg !== undefined) {
          if (minDeg >= maxDeg) {
            addIssue(issues, "invalid_value", `${path}.limits`, "minDeg must be less than maxDeg.", value.limits);
            minDeg = undefined;
            maxDeg = undefined;
          } else if (maxDeg - minDeg > ROBOTICS_LIMITS.maxLimitSpanDeg + 1e-9) {
            addIssue(issues, "invalid_value", `${path}.limits`, `Joint limit span must be at most ${ROBOTICS_LIMITS.maxLimitSpanDeg} degrees.`, value.limits);
            minDeg = undefined;
            maxDeg = undefined;
          }
        }
      }
    }
    const homeDeg = readRequiredFinite(value, "homeDeg", path, issues, {
      min: ROBOTICS_LIMITS.minLimitDeg,
      max: ROBOTICS_LIMITS.maxLimitDeg,
    });
    if (homeDeg !== undefined && minDeg !== undefined && maxDeg !== undefined) {
      if (homeDeg < minDeg - 1e-6 || homeDeg > maxDeg + 1e-6) {
        addIssue(issues, "invalid_value", `${path}.homeDeg`, "homeDeg must lie within joint limits.", homeDeg);
      }
    }
  }
  readOptionalFinite(value, "damping", path, issues, { min: 0, max: ROBOTICS_LIMITS.maxDamping });
  readOptionalFinite(value, "armature", path, issues, { min: 0, max: ROBOTICS_LIMITS.maxArmature });
  readOptionalFinite(value, "frictionLoss", path, issues, {
    min: 0,
    max: ROBOTICS_LIMITS.maxFrictionLoss,
  });
  if (value.actuator !== undefined) {
    validateActuator(value.actuator, `${path}.actuator`, issues);
  }
}

function propLowestZ(prop: RobotProp): number {
  const rotation = mat3FromEulerDeg(prop.rotationDeg ?? [0, 0, 0]);
  if (prop.shape === "box") {
    const [sx, sy, sz] = prop.size ?? [0, 0, 0];
    const extent = Math.abs(rotation[6]) * sx / 2 + Math.abs(rotation[7]) * sy / 2 + Math.abs(rotation[8]) * sz / 2;
    return prop.position[2] - extent;
  }
  if (prop.shape === "cylinder") {
    const radius = prop.radius ?? 0;
    const height = prop.height ?? 0;
    const zAxis = Math.abs(rotation[8]);
    const extent = zAxis * height / 2 + Math.sqrt(Math.max(0, 1 - zAxis * zAxis)) * radius;
    return prop.position[2] - extent;
  }
  return prop.position[2] - (prop.radius ?? 0);
}

function validateProp(value: unknown, path: string, issues: RoboticsValidationIssue[]): void {
  if (!isRecord(value)) {
    addIssue(issues, "invalid_type", path, "Expected a prop object.", value);
    return;
  }
  checkAllowedKeys(
    value,
    ["id", "shape", "size", "radius", "height", "position", "rotationDeg", "massKg", "friction", "fixed", "material"],
    path,
    issues,
  );
  readRequiredString(value, "id", path, issues, {
    maxLength: ROBOTICS_LIMITS.maxIdLength,
    pattern: SLUG_PATTERN,
    patternLabel: "Prop id must be a lowercase slug (a-z, 0-9, _).",
  });
  const shape = readRequiredEnum(value, "shape", ["box", "cylinder", "sphere"] as const, path, issues);
  const dimension = {
    exclusiveMin: true,
    min: ROBOTICS_LIMITS.minPartDimension,
    max: ROBOTICS_LIMITS.maxPartDimension,
  } as const;
  let geometryValid = false;
  if (shape === "box") {
    const size = readVec3(value.size, `${path}.size`, issues, { ...dimension, required: true });
    geometryValid = Boolean(size);
  } else if (shape === "cylinder") {
    const radius = readRequiredFinite(value, "radius", path, issues, dimension);
    const height = readRequiredFinite(value, "height", path, issues, dimension);
    geometryValid = radius !== undefined && height !== undefined;
  } else if (shape === "sphere") {
    const radius = readRequiredFinite(value, "radius", path, issues, dimension);
    geometryValid = radius !== undefined;
  }
  const positionValid = Boolean(readVec3(value.position, `${path}.position`, issues, {
    required: true,
    min: -ROBOTICS_LIMITS.maxCoordinateMeters,
    max: ROBOTICS_LIMITS.maxCoordinateMeters,
  }));
  readVec3(value.rotationDeg, `${path}.rotationDeg`, issues, {
    min: -ROBOTICS_LIMITS.maxPartRotationDeg,
    max: ROBOTICS_LIMITS.maxPartRotationDeg,
  });
  readOptionalFinite(value, "massKg", path, issues, {
    min: ROBOTICS_LIMITS.minMassKg,
    max: ROBOTICS_LIMITS.maxPropMassKg,
  });
  readOptionalFinite(value, "friction", path, issues, { min: 0, max: ROBOTICS_LIMITS.maxFriction });
  readOptionalBoolean(value, "fixed", path, issues);
  if (value.material !== undefined && !isMaterialId(value.material)) {
    addIssue(issues, "invalid_value", `${path}.material`, "Expected a known material id.", value.material);
  }
  if (geometryValid && positionValid && shape && !issues.some((issue) => issue.path === path || issue.path.startsWith(`${path}.`))) {
    const lowest = propLowestZ(value as unknown as RobotProp);
    const tolerance = ROBOTICS_LIMITS.groundToleranceMeters;
    if (Math.abs(lowest) > tolerance) {
      addIssue(
        issues,
        "invalid_value",
        `${path}.position`,
        `Prop "${String(value.id)}" must rest on the ground plane (z=0): lowest point is ${lowest.toFixed(4)} m, expected within ±${tolerance} m.`,
        value.position,
      );
    }
  }
}

function validateConstraint(value: unknown, path: string, issues: RoboticsValidationIssue[]): void {
  if (!isRecord(value)) {
    addIssue(issues, "invalid_type", path, "Expected a constraint object.", value);
    return;
  }
  const type = readRequiredEnum(value, "type", ["connect", "ball", "hinge", "gear"] as const, path, issues);
  if (!type) return;
  readRequiredString(value, "id", path, issues, {
    maxLength: ROBOTICS_LIMITS.maxIdLength,
    pattern: SLUG_PATTERN,
    patternLabel: "Constraint id must be a lowercase slug (a-z, 0-9, _).",
  });
  if (type === "gear") {
    checkAllowedKeys(value, ["id", "type", "jointA", "jointB", "ratio", "offset"], path, issues);
    readRequiredString(value, "jointA", path, issues, {
      maxLength: ROBOTICS_LIMITS.maxIdLength,
      pattern: SLUG_PATTERN,
      patternLabel: "jointA must be a lowercase slug.",
    });
    readRequiredString(value, "jointB", path, issues, {
      maxLength: ROBOTICS_LIMITS.maxIdLength,
      pattern: SLUG_PATTERN,
      patternLabel: "jointB must be a lowercase slug.",
    });
    const ratio = readRequiredFinite(value, "ratio", path, issues, { min: -1000, max: 1000 });
    if (ratio !== undefined && Math.abs(ratio) < 1e-6) {
      addIssue(issues, "invalid_value", `${path}.ratio`, "ratio must be non-zero.", ratio);
    }
    readOptionalFinite(value, "offset", path, issues, { min: -1_000_000, max: 1_000_000 });
    return;
  }
  const pointKeys = ["id", "type", "linkA", "linkB", "anchorA", "anchorB"];
  checkAllowedKeys(value, type === "hinge" ? [...pointKeys, "axis"] : pointKeys, path, issues);
  for (const key of ["linkA", "linkB"] as const) {
    readRequiredString(value, key, path, issues, {
      maxLength: ROBOTICS_LIMITS.maxIdLength,
      pattern: SLUG_PATTERN,
      patternLabel: `${key} must be a lowercase slug.`,
    });
  }
  const anchorRange = {
    required: true,
    min: -ROBOTICS_LIMITS.maxCoordinateMeters,
    max: ROBOTICS_LIMITS.maxCoordinateMeters,
  } as const;
  readVec3(value.anchorA, `${path}.anchorA`, issues, anchorRange);
  readVec3(value.anchorB, `${path}.anchorB`, issues, anchorRange);
  if (type === "hinge") {
    const axis = readVec3(value.axis, `${path}.axis`, issues, {
      required: true,
      min: -ROBOTICS_LIMITS.maxAxisLength,
      max: ROBOTICS_LIMITS.maxAxisLength,
    });
    if (axis && Math.hypot(axis[0], axis[1], axis[2]) < ROBOTICS_LIMITS.minAxisLength) {
      addIssue(issues, "invalid_value", `${path}.axis`, "Constraint hinge axis must be non-zero.", axis);
    }
  }
}

/** Parse and strictly validate a RoboticsProject without touching the circuit. */
export function safeParseRoboticsProject(value: unknown): RoboticsParseResult {
  const issues: RoboticsValidationIssue[] = [];
  if (!isRecord(value)) {
    addIssue(issues, "invalid_type", "$", "Expected a robotics project object.", value);
    return { success: false, issues };
  }

  checkAllowedKeys(value, ["schemaVersion", "name", "links", "joints", "sensors", "mobile", "props", "constraints", "meshAssets"], "$", issues);
  if (value.mobile !== undefined && typeof value.mobile !== "boolean") {
    addIssue(issues, "invalid_type", "$.mobile", "Expected a boolean.", value.mobile);
  }
  if (value.props !== undefined) {
    if (!Array.isArray(value.props)) {
      addIssue(issues, "invalid_type", "$.props", "Expected an array of props.", value.props);
    } else if (value.props.length > ROBOTICS_LIMITS.maxProps) {
      addIssue(
        issues,
        "invalid_value",
        "$.props",
        `A robot scene may contain at most ${ROBOTICS_LIMITS.maxProps} props.`,
        value.props.length,
      );
    } else {
      const seenPropIds = new Set<string>();
      value.props.forEach((rawProp, index) => {
        const path = `$.props[${index}]`;
        validateProp(rawProp, path, issues);
        if (isRecord(rawProp) && typeof rawProp.id === "string") {
          if (seenPropIds.has(rawProp.id)) {
            addIssue(issues, "invalid_value", `${path}.id`, `Duplicate prop id "${rawProp.id}".`, rawProp.id);
          } else {
            seenPropIds.add(rawProp.id);
          }
        }
      });
    }
  }

  if (value.schemaVersion !== ROBOTICS_SCHEMA_VERSION) {
    addIssue(
      issues,
      typeof value.schemaVersion === "number"
        ? "unsupported_version"
        : value.schemaVersion === undefined
          ? "required"
          : "invalid_type",
      "$.schemaVersion",
      `Expected schema version ${ROBOTICS_SCHEMA_VERSION}.`,
      value.schemaVersion,
    );
  }
  readRequiredString(value, "name", "$", issues, { maxLength: ROBOTICS_LIMITS.maxNameLength });

  const meshAssetIds = new Set<string>();
  if (value.meshAssets !== undefined) {
    if (!isRecord(value.meshAssets)) {
      addIssue(issues, "invalid_type", "$.meshAssets", "Expected an object mapping asset ids to mesh assets.", value.meshAssets);
    } else {
      const entries = Object.entries(value.meshAssets);
      if (entries.length > MESH_LIMITS.maxAssets) {
        addIssue(issues, "invalid_value", "$.meshAssets", `A robot may contain at most ${MESH_LIMITS.maxAssets} mesh assets.`, entries.length);
      }
      for (const [assetKey, rawAsset] of entries) {
        const assetPath = `$.meshAssets.${assetKey}`;
        if (!isRecord(rawAsset)) {
          addIssue(issues, "invalid_type", assetPath, "Expected a mesh asset object.", rawAsset);
          continue;
        }
        checkAllowedKeys(rawAsset, ["id", "format", "encoding", "bounds", "vertexCount", "triangleCount", "data"], assetPath, issues);
        if (rawAsset.id !== assetKey) {
          addIssue(issues, "invalid_value", `${assetPath}.id`, `Mesh asset key "${assetKey}" must equal asset.id "${String(rawAsset.id)}".`, rawAsset.id);
        }
        const assetProblems = validateMeshAsset(rawAsset as unknown as RobotMeshAsset);
        for (const problem of assetProblems) addIssue(issues, "invalid_value", assetPath, problem, rawAsset);
        if (assetProblems.length === 0) meshAssetIds.add(assetKey);
      }
    }
  }

  const linkIds: string[] = [];
  const linksByIndex: Array<{ link: RobotLink; index: number }> = [];
  if (!Array.isArray(value.links)) {
    addIssue(
      issues,
      value.links === undefined ? "required" : "invalid_type",
      "$.links",
      "Expected an array of robot links.",
      value.links,
    );
  } else if (value.links.length < 1 || value.links.length > ROBOTICS_LIMITS.maxLinks) {
    addIssue(
      issues,
      "invalid_value",
      "$.links",
      `Expected between 1 and ${ROBOTICS_LIMITS.maxLinks} links.`,
      value.links.length,
    );
  } else {
    let totalParts = 0;
    const seenLinkIds = new Set<string>();
    value.links.forEach((rawLink, index) => {
      const path = `$.links[${index}]`;
      validateLink(rawLink, path, issues);
      if (isRecord(rawLink) && Array.isArray(rawLink.parts)) {
        totalParts += rawLink.parts.length;
        rawLink.parts.forEach((rawPart, partIndex) => {
          if (isRecord(rawPart) && rawPart.kind === "mesh" && typeof rawPart.assetId === "string" && !meshAssetIds.has(rawPart.assetId)) {
            addIssue(issues, "invalid_value", `$.links[${index}].parts[${partIndex}].assetId`, `Unknown mesh asset "${rawPart.assetId}". Add it to meshAssets or import the mesh first.`, rawPart.assetId);
          }
        });
      }
      if (isRecord(rawLink) && typeof rawLink.id === "string") {
        if (seenLinkIds.has(rawLink.id)) {
          addIssue(issues, "invalid_value", `${path}.id`, `Duplicate link id "${rawLink.id}".`, rawLink.id);
        } else {
          seenLinkIds.add(rawLink.id);
          linkIds.push(rawLink.id);
        }
        linksByIndex.push({ link: rawLink as unknown as RobotLink, index });
      }
    });
    if (totalParts > ROBOTICS_LIMITS.maxTotalParts) {
      addIssue(
        issues,
        "invalid_value",
        "$.links",
        `A robot may contain at most ${ROBOTICS_LIMITS.maxTotalParts} parts.`,
        totalParts,
      );
    }
  }

  const jointsByIndex: Array<{ joint: RobotJoint; index: number }> = [];
  const boundComponentIds = new Map<string, string>();
  if (!Array.isArray(value.joints)) {
    addIssue(
      issues,
      value.joints === undefined ? "required" : "invalid_type",
      "$.joints",
      "Expected an array of robot joints.",
      value.joints,
    );
  } else if (value.joints.length > ROBOTICS_LIMITS.maxJoints) {
    addIssue(
      issues,
      "invalid_value",
      "$.joints",
      `A robot may contain at most ${ROBOTICS_LIMITS.maxJoints} joints.`,
      value.joints.length,
    );
  } else {
    const seenJointIds = new Set<string>();
    value.joints.forEach((rawJoint, index) => {
      const path = `$.joints[${index}]`;
      validateJoint(rawJoint, path, issues);
      if (isRecord(rawJoint) && typeof rawJoint.id === "string") {
        if (seenJointIds.has(rawJoint.id)) {
          addIssue(issues, "invalid_value", `${path}.id`, `Duplicate joint id "${rawJoint.id}".`, rawJoint.id);
        } else {
          seenJointIds.add(rawJoint.id);
        }
        if (isRecord(rawJoint.actuator) && typeof rawJoint.actuator.componentId === "string") {
          const previous = boundComponentIds.get(rawJoint.actuator.componentId);
          if (previous) {
            addIssue(
              issues,
              "invalid_value",
              `${path}.actuator.componentId`,
              `Servo component "${rawJoint.actuator.componentId}" is already bound by joint "${previous}".`,
              rawJoint.actuator.componentId,
            );
          } else {
            boundComponentIds.set(rawJoint.actuator.componentId, rawJoint.id);
          }
        }
      }
      if (isRecord(rawJoint)) {
        jointsByIndex.push({ joint: rawJoint as unknown as RobotJoint, index });
      }
    });
  }

  // Gripper actuators share the same circuit servo pool as joint actuators.
  if (Array.isArray(value.links)) {
    value.links.forEach((rawLink, linkIndex) => {
      if (!isRecord(rawLink) || !Array.isArray(rawLink.parts)) return;
      const linkId = typeof rawLink.id === "string" ? rawLink.id : `link_${linkIndex}`;
      rawLink.parts.forEach((rawPart, partIndex) => {
        if (!isRecord(rawPart) || rawPart.kind !== "gripper" || !isRecord(rawPart.actuator)) return;
        const componentId = rawPart.actuator.componentId;
        if (typeof componentId !== "string") return;
        const path = `$.links[${linkIndex}].parts[${partIndex}].actuator.componentId`;
        const previous = boundComponentIds.get(componentId);
        if (previous) {
          addIssue(
            issues,
            "invalid_value",
            path,
            `Servo component "${componentId}" is already bound by ${previous}.`,
            componentId,
          );
        } else {
          boundComponentIds.set(componentId, `gripper on link "${linkId}"`);
        }
      });
    });
  }

  if (value.sensors !== undefined) {
    if (!Array.isArray(value.sensors)) {
      addIssue(issues, "invalid_type", "$.sensors", "Expected an array of sensor bindings.", value.sensors);
    } else if (value.sensors.length > ROBOTICS_LIMITS.maxJoints) {
      addIssue(
        issues,
        "invalid_value",
        "$.sensors",
        `A robot may contain at most ${ROBOTICS_LIMITS.maxJoints} sensor bindings.`,
        value.sensors.length,
      );
    } else {
      const knownJointIds = new Set(
        jointsByIndex
          .map(({ joint }) => joint.id)
          .filter((id): id is string => typeof id === "string"),
      );
      const seenSensorComponents = new Map<string, number>();
      const seenSensorJoints = new Map<string, number>();
      value.sensors.forEach((rawSensor, index) => {
        const path = `$.sensors[${index}]`;
        if (!isRecord(rawSensor)) {
          addIssue(issues, "invalid_type", path, "Expected a sensor binding object.", rawSensor);
          return;
        }
        checkAllowedKeys(rawSensor, ["componentId", "jointId"], path, issues);
        const componentId = readRequiredString(rawSensor, "componentId", path, issues, {
          maxLength: ROBOTICS_LIMITS.maxComponentIdLength,
          pattern: COMPONENT_ID_PATTERN,
          patternLabel: "componentId must use letters, digits, _ or -.",
        });
        const jointId = readRequiredString(rawSensor, "jointId", path, issues, {
          maxLength: ROBOTICS_LIMITS.maxIdLength,
          pattern: SLUG_PATTERN,
          patternLabel: "jointId must be a lowercase slug.",
        });
        if (componentId) {
          const previous = seenSensorComponents.get(componentId);
          if (previous !== undefined) {
            addIssue(
              issues,
              "invalid_value",
              `${path}.componentId`,
              `Sensor component "${componentId}" is already bound at $.sensors[${previous}].`,
              componentId,
            );
          } else {
            seenSensorComponents.set(componentId, index);
          }
        }
        if (jointId) {
          if (!knownJointIds.has(jointId)) {
            addIssue(
              issues,
              "invalid_value",
              `${path}.jointId`,
              `Unknown joint "${jointId}".`,
              jointId,
            );
          }
          const previous = seenSensorJoints.get(jointId);
          if (previous !== undefined) {
            addIssue(
              issues,
              "invalid_value",
              `${path}.jointId`,
              `Joint "${jointId}" already has a sensor binding at $.sensors[${previous}].`,
              jointId,
            );
          } else {
            seenSensorJoints.set(jointId, index);
          }
        }
      });
    }
  }

  if (value.constraints !== undefined) {
    if (!Array.isArray(value.constraints)) {
      addIssue(issues, "invalid_type", "$.constraints", "Expected an array of constraints.", value.constraints);
    } else if (value.constraints.length > ROBOTICS_LIMITS.maxConstraints) {
      addIssue(
        issues,
        "invalid_value",
        "$.constraints",
        `A robot may contain at most ${ROBOTICS_LIMITS.maxConstraints} constraints.`,
        value.constraints.length,
      );
    } else {
      const seenConstraintIds = new Set<string>();
      const linkIdSet = new Set(linkIds);
      const jointIdSet = new Set(
        jointsByIndex
          .map(({ joint }) => joint.id)
          .filter((id): id is string => typeof id === "string"),
      );
      value.constraints.forEach((rawConstraint, index) => {
        const path = `$.constraints[${index}]`;
        validateConstraint(rawConstraint, path, issues);
        if (!isRecord(rawConstraint)) return;
        if (typeof rawConstraint.id === "string") {
          if (seenConstraintIds.has(rawConstraint.id)) {
            addIssue(issues, "invalid_value", `${path}.id`, `Duplicate constraint id "${rawConstraint.id}".`, rawConstraint.id);
          } else {
            seenConstraintIds.add(rawConstraint.id);
          }
        }
        if (rawConstraint.type === "gear") {
          for (const key of ["jointA", "jointB"] as const) {
            const jointId = rawConstraint[key];
            if (typeof jointId === "string" && !jointIdSet.has(jointId)) {
              addIssue(issues, "invalid_value", `${path}.${key}`, `Unknown joint "${jointId}".`, jointId);
            }
          }
          if (typeof rawConstraint.jointA === "string" && rawConstraint.jointA === rawConstraint.jointB) {
            addIssue(issues, "invalid_value", `${path}.jointB`, "A gear constraint must couple two different joints.", rawConstraint.jointB);
          }
        } else if (rawConstraint.type === "connect" || rawConstraint.type === "ball" || rawConstraint.type === "hinge") {
          for (const key of ["linkA", "linkB"] as const) {
            const linkId = rawConstraint[key];
            if (typeof linkId === "string" && !linkIdSet.has(linkId)) {
              addIssue(issues, "invalid_value", `${path}.${key}`, `Unknown link "${linkId}".`, linkId);
            }
          }
          if (typeof rawConstraint.linkA === "string" && rawConstraint.linkA === rawConstraint.linkB) {
            addIssue(issues, "invalid_value", `${path}.linkB`, "A closure constraint must connect two different links.", rawConstraint.linkB);
          }
        }
      });
    }
  }

  // Structural tree validation is only meaningful when the link/joint
  // references are strings we can inspect.
  const knownLinks = new Set(linkIds);
  const childrenByParent = new Map<string, Array<{ childId: string; jointIndex: number }>>();
  const parentByChild = new Map<string, { parentId: string; jointIndex: number; jointId: string }>();
  let structureReadable = Array.isArray(value.links) && Array.isArray(value.joints) && linkIds.length > 0;
  for (const { joint, index } of jointsByIndex) {
    if (typeof joint.parentLinkId !== "string" || typeof joint.childLinkId !== "string") {
      structureReadable = false;
      continue;
    }
    if (!knownLinks.has(joint.parentLinkId)) {
      addIssue(
        issues,
        "invalid_value",
        `$.joints[${index}].parentLinkId`,
        `Unknown parent link "${joint.parentLinkId}".`,
        joint.parentLinkId,
      );
      structureReadable = false;
      continue;
    }
    if (!knownLinks.has(joint.childLinkId)) {
      addIssue(
        issues,
        "invalid_value",
        `$.joints[${index}].childLinkId`,
        `Unknown child link "${joint.childLinkId}".`,
        joint.childLinkId,
      );
      structureReadable = false;
      continue;
    }
    if (joint.parentLinkId === joint.childLinkId) {
      addIssue(
        issues,
        "invalid_value",
        `$.joints[${index}].childLinkId`,
        "A joint cannot connect a link to itself.",
        joint.childLinkId,
      );
      structureReadable = false;
      continue;
    }
    const existingParent = parentByChild.get(joint.childLinkId);
    if (existingParent) {
      addIssue(
        issues,
        "invalid_value",
        `$.joints[${index}].childLinkId`,
        `Link "${joint.childLinkId}" already has parent joint "${existingParent.jointId}".`,
        joint.childLinkId,
      );
      structureReadable = false;
      continue;
    }
    parentByChild.set(joint.childLinkId, {
      parentId: joint.parentLinkId,
      jointIndex: index,
      jointId: typeof joint.id === "string" ? joint.id : String(index),
    });
    const siblings = childrenByParent.get(joint.parentLinkId) ?? [];
    siblings.push({ childId: joint.childLinkId, jointIndex: index });
    childrenByParent.set(joint.parentLinkId, siblings);
  }

  let rootLink: { link: RobotLink; index: number } | undefined;
  if (structureReadable) {
    const roots = linksByIndex.filter(({ link }) => !parentByChild.has(link.id));
    if (roots.length !== 1) {
      addIssue(
        issues,
        "invalid_value",
        "$.joints",
        roots.length === 0
          ? "Robot link tree has no root (cycle detected)."
          : `Robot must have exactly one root link; found ${roots.length}. Connect every link into one tree.`,
      );
    } else {
      rootLink = { link: roots[0].link, index: roots[0].index };
      const visited = new Set<string>([rootLink.link.id]);
      const queue = [rootLink.link.id];
      while (queue.length > 0) {
        const current = queue.shift()!;
        for (const child of childrenByParent.get(current) ?? []) {
          if (visited.has(child.childId)) continue;
          visited.add(child.childId);
          queue.push(child.childId);
        }
      }
      if (visited.size !== knownLinks.size) {
        const unreachable = [...knownLinks].filter((id) => !visited.has(id));
        addIssue(
          issues,
          "invalid_value",
          "$.joints",
          `All links must be connected to the root link; unreachable: ${unreachable.join(", ")}.`,
        );
      }
    }
  }

  // A root link must physically rest on the ground plane. Skip this check if
  // the root link already has field-level issues so the report stays focused.
  if (rootLink) {
    const rootPathPrefix = `$.links[${rootLink.index}]`;
    const rootHasFieldIssues = issues.some((issue) => issue.path.startsWith(rootPathPrefix));
    if (!rootHasFieldIssues) {
      try {
        const bounds = linkAabb(rootLink.link);
        const tolerance = ROBOTICS_LIMITS.groundToleranceMeters;
        if (value.mobile === true) {
          if (bounds.min[2] < -tolerance || bounds.min[2] > 0.15) {
            addIssue(
              issues,
              "invalid_value",
              rootPathPrefix,
              `Mobile robot root link "${rootLink.link.id}" must clear the ground plane within 0..0.15 m: lowest point is ${bounds.min[2].toFixed(4)} m.`,
            );
          }
        } else if (bounds.min[2] < -tolerance || bounds.min[2] > tolerance) {
          addIssue(
            issues,
            "invalid_value",
            rootPathPrefix,
            `Root link "${rootLink.link.id}" must rest on the ground plane (z=0): lowest point is ${bounds.min[2].toFixed(4)} m, expected within ±${tolerance} m.`,
          );
        }
      } catch {
        addIssue(issues, "invalid_value", rootPathPrefix, "Could not compute root link bounds.");
      }
    }
  }

  if (issues.length > 0) return { success: false, issues };
  return { success: true, data: value as unknown as RoboticsProject };
}

export function parseRoboticsProject(value: unknown): RoboticsProject {
  const result = safeParseRoboticsProject(value);
  if (!result.success) throw new RoboticsValidationError(result.issues);
  return result.data;
}

export function cloneRoboticsProject(project: RoboticsProject): RoboticsProject {
  return structuredClone(project);
}
