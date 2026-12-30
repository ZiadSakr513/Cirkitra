/**
 * Kinematic 3D robot description stored on a circuit project.
 *
 * Data-only, JSON-serializable, URDF-shaped:
 * - lengths in meters, angles in degrees
 * - right-handed frame, +Z up
 * - a rooted tree of links connected by revolute joints
 * - optional actuator binding from a joint to a servo component in the circuit
 */

export const ROBOTICS_SCHEMA_VERSION = 1 as const;

export const ROBOTICS_LIMITS = {
  maxLinks: 12,
  maxJoints: 10,
  maxGeometryPerLink: 8,
  maxTotalGeometry: 48,
  maxPartsPerLink: 12,
  maxTotalParts: 60,
  maxPartDimension: 0.6,
  maxPartRotationDeg: 720,
  maxDimensionMeters: 5,
  maxCoordinateMeters: 10,
  minAxisLength: 1e-6,
  minLimitDeg: -360,
  maxLimitDeg: 360,
  maxLimitSpanDeg: 360,
  maxOffsetDeg: 720,
  maxNameLength: 120,
  maxLinkNameLength: 80,
  maxJointNameLength: 80,
  maxIdLength: 48,
} as const;

/** Meters; right-handed; +Z up. */
export type Vec3 = [number, number, number];

export type RobotGeometry =
  | { kind: "box"; size: Vec3; origin?: Vec3; color?: string }
  | { kind: "cylinder"; radius: number; height: number; origin?: Vec3; color?: string }
  | { kind: "sphere"; radius: number; origin?: Vec3; color?: string };

export type RobotPartMaterial =
  | "aluminum"
  | "aluminum-dark"
  | "aluminum-black"
  | "acrylic"
  | "plastic-dark"
  | "plastic-light"
  | "brass"
  | "steel"
  | "rubber"
  // Legacy materials from v1 robot models (accepted for saved projects, never emitted by new generation).
  | "servo-blue"
  | "servo-black"
  | "pcb-green"
  | "lens-glass"
  | "led-red"
  | "led-green"
  | "led-amber";

export const MECHANICAL_PART_MATERIALS: readonly RobotPartMaterial[] = [
  "aluminum",
  "aluminum-dark",
  "aluminum-black",
  "acrylic",
  "plastic-dark",
  "plastic-light",
  "brass",
  "steel",
  "rubber",
];

export type RobotPartKind =
  | "plate"
  | "disc"
  | "link"
  | "strut"
  | "bracket"
  | "gripper"
  | "screw"
  | "standoff"
  | "camera"; // legacy v1 part; accepted for saved projects, rejected in new generations

/** Part kinds emitted by the current mechanical kit and AI generation. */
export const MECHANICAL_PART_KINDS: readonly RobotPartKind[] = [
  "plate",
  "disc",
  "link",
  "strut",
  "bracket",
  "gripper",
  "screw",
  "standoff",
];

export function isMechanicalPartMaterial(material: RobotPartMaterial): boolean {
  return (MECHANICAL_PART_MATERIALS as readonly string[]).includes(material);
}

interface RobotPartCommon {
  origin?: Vec3;
  rotationDeg?: Vec3;
  material?: RobotPartMaterial;
}

export type RobotPart = RobotPartCommon &
  (
    | { kind: "plate"; size: Vec3; cornerRadius?: number; holes?: "none" | "corners" | "grid" | "slot" }
    | {
        kind: "disc";
        radius: number;
        thickness?: number;
        teeth?: boolean;
        holes?: "none" | "boltCircle" | "center";
      }
    | {
        kind: "link";
        /** Accepted for legacy saved models; the mechanical link builder ignores it. */
        style?: "beam" | "channel" | "flat";
        length: number;
        width?: number;
        thickness?: number;
        lighteningHoles?: boolean;
      }
    | { kind: "strut"; length: number; width?: number; thickness?: number; holes?: boolean }
    | {
        kind: "bracket";
        style: "u" | "l" | "pan-tilt";
        width?: number;
        height?: number;
        depth?: number;
        thickness?: number;
      }
    | { kind: "camera"; boardWidth?: number; boardHeight?: number; lensRadius?: number } // legacy v1
    | { kind: "gripper"; fingerLength?: number; width?: number; opening?: number }
    | { kind: "screw"; length?: number; radius?: number }
    | { kind: "standoff"; length?: number; radius?: number }
  );

export interface RobotServoHardware {
  model?: "sg90" | "mg996r" | "auto";
  horn?: "single" | "double" | "none";
  flip?: boolean;
}

export interface RobotLink {
  id: string;
  name: string;
  /** Legacy primitive geometry (still supported for existing projects). */
  geometry?: RobotGeometry[];
  /** Realistic hardware parts rendered in the link-local frame. */
  parts?: RobotPart[];
}

export interface RobotJointActuator {
  componentId: string;
  direction: 1 | -1;
  offsetDeg: number;
}

export interface RobotJoint {
  id: string;
  name: string;
  type: "revolute";
  parentLinkId: string;
  childLinkId: string;
  origin: Vec3;
  axis: Vec3;
  limits: { minDeg: number; maxDeg: number };
  homeDeg: number;
  actuator?: RobotJointActuator;
  /** Optional visual servo model override for the automatic joint hardware. */
  servoHardware?: RobotServoHardware;
}

export interface RoboticsProject {
  schemaVersion: typeof ROBOTICS_SCHEMA_VERSION;
  name: string;
  links: RobotLink[];
  joints: RobotJoint[];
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

const LINK_OR_JOINT_ID = /^[a-z][a-z0-9_]*$/;
const COMPONENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const COLOR = /^#[0-9a-f]{6}$/;
const GEOMETRY_KINDS = new Set(["box", "cylinder", "sphere"]);
const PART_MATERIALS = new Set<RobotPartMaterial>([
  "aluminum",
  "aluminum-dark",
  "aluminum-black",
  "acrylic",
  "plastic-dark",
  "plastic-light",
  "brass",
  "steel",
  "rubber",
  "servo-blue",
  "servo-black",
  "pcb-green",
  "lens-glass",
  "led-red",
  "led-green",
  "led-amber",
]);
const PART_KINDS = new Set<RobotPartKind>([
  "plate",
  "disc",
  "link",
  "strut",
  "bracket",
  "gripper",
  "screw",
  "standoff",
  "camera",
]);
const PLATE_HOLE_STYLES = new Set(["none", "corners", "grid", "slot"]);
const DISC_HOLE_STYLES = new Set(["none", "boltCircle", "center"]);
const LINK_STYLES = new Set(["beam", "channel", "flat"]);
const BRACKET_STYLES = new Set(["u", "l", "pan-tilt"]);
const SERVO_HARDWARE_MODELS = new Set(["sg90", "mg996r", "auto"]);
const SERVO_HARDWARE_HORNS = new Set(["single", "double", "none"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function rejectUnknownKeys(
  object: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  issues: RoboticsValidationIssue[],
) {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) {
      issues.push({
        code: "invalid_value",
        path: `${path}.${key}`,
        message: "Unknown field.",
        received: object[key],
      });
    }
  }
}

function validateSlug(
  value: unknown,
  path: string,
  issues: RoboticsValidationIssue[],
  pattern: RegExp = LINK_OR_JOINT_ID,
  maxLength: number = ROBOTICS_LIMITS.maxIdLength,
): value is string {
  if (typeof value !== "string") {
    issues.push({
      code: value === undefined ? "required" : "invalid_type",
      path,
      message: "Expected a string identifier.",
      received: value,
    });
    return false;
  }
  if (value.length > maxLength || !pattern.test(value)) {
    issues.push({
      code: "invalid_value",
      path,
      message: `Expected an identifier matching ${pattern.source} (max ${maxLength} characters).`,
      received: value,
    });
    return false;
  }
  return true;
}

function validateName(
  value: unknown,
  path: string,
  maxLength: number,
  issues: RoboticsValidationIssue[],
) {
  if (typeof value !== "string") {
    issues.push({
      code: value === undefined ? "required" : "invalid_type",
      path,
      message: "Expected a string.",
      received: value,
    });
    return;
  }
  if (!value.trim() || value.length > maxLength) {
    issues.push({
      code: "invalid_value",
      path,
      message: `Expected a non-empty string of at most ${maxLength} characters.`,
      received: value,
    });
  }
}

function validateVec3(
  value: unknown,
  path: string,
  issues: RoboticsValidationIssue[],
  options: { maxAbs: number; positive?: boolean; nonZero?: boolean },
): value is Vec3 {
  if (!Array.isArray(value) || value.length !== 3) {
    issues.push({
      code: value === undefined ? "required" : "invalid_type",
      path,
      message: "Expected a [x, y, z] array of three finite numbers.",
      received: value,
    });
    return false;
  }
  let valid = true;
  let nonZero = false;
  for (let index = 0; index < 3; index += 1) {
    const component = value[index];
    if (!isFiniteNumber(component)) {
      issues.push({
        code: "invalid_type",
        path: `${path}[${index}]`,
        message: "Expected a finite number.",
        received: component,
      });
      valid = false;
      continue;
    }
    if (Math.abs(component) > options.maxAbs) {
      issues.push({
        code: "invalid_value",
        path: `${path}[${index}]`,
        message: `Magnitude must not exceed ${options.maxAbs}.`,
        received: component,
      });
      valid = false;
    }
    if (options.positive && component <= 0) {
      issues.push({
        code: "invalid_value",
        path: `${path}[${index}]`,
        message: "Expected a positive number.",
        received: component,
      });
      valid = false;
    }
    if (component !== 0) nonZero = true;
  }
  if (options.nonZero && valid && !nonZero) {
    issues.push({
      code: "invalid_value",
      path,
      message: "Axis vector must not be the zero vector.",
      received: value,
    });
    valid = false;
  }
  return valid;
}

function validateOrigin(value: unknown, path: string, issues: RoboticsValidationIssue[]) {
  if (value === undefined) return;
  validateVec3(value, path, issues, { maxAbs: ROBOTICS_LIMITS.maxCoordinateMeters });
}

function validateColor(value: unknown, path: string, issues: RoboticsValidationIssue[]) {
  if (value === undefined) return;
  if (typeof value !== "string" || !COLOR.test(value)) {
    issues.push({
      code: "invalid_value",
      path,
      message: "Expected a lowercase #rrggbb color.",
      received: value,
    });
  }
}

function validatePositiveDimension(
  value: unknown,
  path: string,
  issues: RoboticsValidationIssue[],
) {
  if (!isFiniteNumber(value)) {
    issues.push({
      code: value === undefined ? "required" : "invalid_type",
      path,
      message: "Expected a finite positive number in meters.",
      received: value,
    });
    return;
  }
  if (value <= 0 || value > ROBOTICS_LIMITS.maxDimensionMeters) {
    issues.push({
      code: "invalid_value",
      path,
      message: `Expected a number greater than 0 and at most ${ROBOTICS_LIMITS.maxDimensionMeters}.`,
      received: value,
    });
  }
}

function validateGeometry(
  value: unknown,
  path: string,
  issues: RoboticsValidationIssue[],
): boolean {
  if (!isRecord(value)) {
    issues.push({
      code: "invalid_type",
      path,
      message: "Expected a geometry primitive object.",
      received: value,
    });
    return false;
  }
  if (typeof value.kind !== "string" || !GEOMETRY_KINDS.has(value.kind)) {
    issues.push({
      code: value.kind === undefined ? "required" : "invalid_value",
      path: `${path}.kind`,
      message: 'Expected one of "box", "cylinder", or "sphere".',
      received: value.kind,
    });
    rejectUnknownKeys(value, ["kind", "size", "radius", "height", "origin", "color"], path, issues);
    return false;
  }
  const before = issues.length;
  validateOrigin(value.origin, `${path}.origin`, issues);
  validateColor(value.color, `${path}.color`, issues);
  if (value.kind === "box") {
    rejectUnknownKeys(value, ["kind", "size", "origin", "color"], path, issues);
    validateVec3(value.size, `${path}.size`, issues, {
      maxAbs: ROBOTICS_LIMITS.maxDimensionMeters,
      positive: true,
    });
  } else if (value.kind === "cylinder") {
    rejectUnknownKeys(value, ["kind", "radius", "height", "origin", "color"], path, issues);
    validatePositiveDimension(value.radius, `${path}.radius`, issues);
    validatePositiveDimension(value.height, `${path}.height`, issues);
  } else {
    rejectUnknownKeys(value, ["kind", "radius", "origin", "color"], path, issues);
    validatePositiveDimension(value.radius, `${path}.radius`, issues);
  }
  return issues.length === before;
}

function validatePartDimension(
  value: unknown,
  path: string,
  issues: RoboticsValidationIssue[],
  min: number,
  max: number = ROBOTICS_LIMITS.maxPartDimension,
  required = true,
) {
  if (!isFiniteNumber(value)) {
    if (value === undefined && !required) return;
    issues.push({
      code: value === undefined ? "required" : "invalid_type",
      path,
      message: "Expected a finite number in meters.",
      received: value,
    });
    return;
  }
  if (value < min || value > max) {
    issues.push({
      code: "invalid_value",
      path,
      message: `Expected a number between ${min} and ${max}.`,
      received: value,
    });
  }
}

function validatePartEnum(
  value: unknown,
  path: string,
  allowed: ReadonlySet<string>,
  issues: RoboticsValidationIssue[],
  required = true,
) {
  if (value === undefined && !required) return;
  if (typeof value !== "string" || !allowed.has(value)) {
    issues.push({
      code: value === undefined ? "required" : "invalid_value",
      path,
      message: `Expected one of: ${[...allowed].join(", ")}.`,
      received: value,
    });
  }
}

function validatePartRotation(value: unknown, path: string, issues: RoboticsValidationIssue[]) {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length !== 3 || !value.every(isFiniteNumber)) {
    issues.push({
      code: "invalid_type",
      path,
      message: "Expected a [x, y, z] array of finite rotation angles in degrees.",
      received: value,
    });
    return;
  }
  for (let index = 0; index < 3; index += 1) {
    if (Math.abs(value[index]) > ROBOTICS_LIMITS.maxPartRotationDeg) {
      issues.push({
        code: "invalid_value",
        path: `${path}[${index}]`,
        message: `Rotation magnitude must not exceed ${ROBOTICS_LIMITS.maxPartRotationDeg} degrees.`,
        received: value[index],
      });
    }
  }
}

const PART_COMMON_KEYS = ["kind", "origin", "rotationDeg", "material"] as const;
const PART_KIND_KEYS: Record<RobotPartKind, string[]> = {
  plate: ["size", "cornerRadius", "holes"],
  disc: ["radius", "thickness", "teeth", "holes"],
  link: ["style", "length", "width", "thickness", "lighteningHoles"],
  strut: ["length", "width", "thickness", "holes"],
  bracket: ["style", "width", "height", "depth", "thickness"],
  camera: ["boardWidth", "boardHeight", "lensRadius"],
  gripper: ["fingerLength", "width", "opening"],
  screw: ["length", "radius"],
  standoff: ["length", "radius"],
};

function validatePart(
  value: unknown,
  path: string,
  issues: RoboticsValidationIssue[],
): boolean {
  if (!isRecord(value)) {
    issues.push({
      code: "invalid_type",
      path,
      message: "Expected a hardware part object.",
      received: value,
    });
    return false;
  }
  if (typeof value.kind !== "string" || !PART_KINDS.has(value.kind as RobotPartKind)) {
    issues.push({
      code: value.kind === undefined ? "required" : "invalid_value",
      path: `${path}.kind`,
      message: `Expected one of: ${[...PART_KINDS].join(", ")}.`,
      received: value.kind,
    });
    return false;
  }
  const kind = value.kind as RobotPartKind;
  const before = issues.length;
  rejectUnknownKeys(value, [...PART_COMMON_KEYS, ...PART_KIND_KEYS[kind]], path, issues);
  validateOrigin(value.origin, `${path}.origin`, issues);
  validatePartRotation(value.rotationDeg, `${path}.rotationDeg`, issues);
  if (value.material !== undefined) {
    if (typeof value.material !== "string" || !PART_MATERIALS.has(value.material as RobotPartMaterial)) {
      issues.push({
        code: "invalid_value",
        path: `${path}.material`,
        message: `Expected one of: ${[...PART_MATERIALS].join(", ")}.`,
        received: value.material,
      });
    }
  }

  switch (kind) {
    case "plate": {
      validateVec3(value.size, `${path}.size`, issues, {
        maxAbs: ROBOTICS_LIMITS.maxPartDimension,
        positive: true,
      });
      validatePartDimension(value.cornerRadius, `${path}.cornerRadius`, issues, 0, 0.1, false);
      validatePartEnum(value.holes, `${path}.holes`, PLATE_HOLE_STYLES, issues, false);
      break;
    }
    case "disc": {
      validatePartDimension(value.radius, `${path}.radius`, issues, 0.005, 0.25);
      validatePartDimension(value.thickness, `${path}.thickness`, issues, 0.001, 0.05, false);
      validatePartEnum(value.holes, `${path}.holes`, DISC_HOLE_STYLES, issues, false);
      if (value.teeth !== undefined && typeof value.teeth !== "boolean") {
        issues.push({
          code: "invalid_type",
          path: `${path}.teeth`,
          message: "Expected a boolean.",
          received: value.teeth,
        });
      }
      break;
    }
    case "link": {
      validatePartEnum(value.style, `${path}.style`, LINK_STYLES, issues, false);
      validatePartDimension(value.length, `${path}.length`, issues, 0.01);
      validatePartDimension(value.width, `${path}.width`, issues, 0.004, 0.25, false);
      validatePartDimension(value.thickness, `${path}.thickness`, issues, 0.001, 0.06, false);
      if (value.lighteningHoles !== undefined && typeof value.lighteningHoles !== "boolean") {
        issues.push({
          code: "invalid_type",
          path: `${path}.lighteningHoles`,
          message: "Expected a boolean.",
          received: value.lighteningHoles,
        });
      }
      break;
    }
    case "strut": {
      validatePartDimension(value.length, `${path}.length`, issues, 0.01);
      validatePartDimension(value.width, `${path}.width`, issues, 0.004, 0.25, false);
      validatePartDimension(value.thickness, `${path}.thickness`, issues, 0.001, 0.06, false);
      if (value.holes !== undefined && typeof value.holes !== "boolean") {
        issues.push({
          code: "invalid_type",
          path: `${path}.holes`,
          message: "Expected a boolean.",
          received: value.holes,
        });
      }
      break;
    }
    case "bracket": {
      validatePartEnum(value.style, `${path}.style`, BRACKET_STYLES, issues, true);
      validatePartDimension(value.width, `${path}.width`, issues, 0.005, 0.35, false);
      validatePartDimension(value.height, `${path}.height`, issues, 0.005, 0.35, false);
      validatePartDimension(value.depth, `${path}.depth`, issues, 0.005, 0.35, false);
      validatePartDimension(value.thickness, `${path}.thickness`, issues, 0.001, 0.04, false);
      break;
    }
    case "camera": {
      validatePartDimension(value.boardWidth, `${path}.boardWidth`, issues, 0.005, 0.15, false);
      validatePartDimension(value.boardHeight, `${path}.boardHeight`, issues, 0.005, 0.15, false);
      validatePartDimension(value.lensRadius, `${path}.lensRadius`, issues, 0.001, 0.06, false);
      break;
    }
    case "gripper": {
      validatePartDimension(value.fingerLength, `${path}.fingerLength`, issues, 0.005, 0.2, false);
      validatePartDimension(value.width, `${path}.width`, issues, 0.005, 0.2, false);
      validatePartDimension(value.opening, `${path}.opening`, issues, 0, 0.15, false);
      break;
    }
    case "screw": {
      validatePartDimension(value.length, `${path}.length`, issues, 0.001, 0.1, false);
      validatePartDimension(value.radius, `${path}.radius`, issues, 0.0005, 0.02, false);
      break;
    }
    case "standoff": {
      validatePartDimension(value.length, `${path}.length`, issues, 0.001, 0.1, false);
      validatePartDimension(value.radius, `${path}.radius`, issues, 0.0005, 0.02, false);
      break;
    }
  }
  return issues.length === before;
}

function validateServoHardware(
  value: unknown,
  path: string,
  issues: RoboticsValidationIssue[],
) {
  if (value === undefined) return;
  if (!isRecord(value)) {
    issues.push({
      code: "invalid_type",
      path,
      message: "Expected a servoHardware object.",
      received: value,
    });
    return;
  }
  rejectUnknownKeys(value, ["model", "horn", "flip"], path, issues);
  validatePartEnum(value.model, `${path}.model`, SERVO_HARDWARE_MODELS, issues, false);
  validatePartEnum(value.horn, `${path}.horn`, SERVO_HARDWARE_HORNS, issues, false);
  if (value.flip !== undefined && typeof value.flip !== "boolean") {
    issues.push({
      code: "invalid_type",
      path: `${path}.flip`,
      message: "Expected a boolean.",
      received: value.flip,
    });
  }
}

function validateLink(
  value: unknown,
  path: string,
  issues: RoboticsValidationIssue[],
  seenIds: Set<string>,
): { geometryCount: number; partCount: number; id?: string } {
  if (!isRecord(value)) {
    issues.push({
      code: "invalid_type",
      path,
      message: "Expected a link object.",
      received: value,
    });
    return { geometryCount: 0, partCount: 0 };
  }
  rejectUnknownKeys(value, ["id", "name", "geometry", "parts"], path, issues);
  let id: string | undefined;
  if (validateSlug(value.id, `${path}.id`, issues)) {
    if (seenIds.has(value.id)) {
      issues.push({
        code: "invalid_value",
        path: `${path}.id`,
        message: "Duplicate link identifier.",
        received: value.id,
      });
    } else {
      seenIds.add(value.id);
      id = value.id;
    }
  }
  validateName(value.name, `${path}.name`, ROBOTICS_LIMITS.maxLinkNameLength, issues);

  let geometryCount = 0;
  let partCount = 0;
  const hasGeometry = value.geometry !== undefined;
  const hasParts = value.parts !== undefined;
  if (!hasGeometry && !hasParts) {
    issues.push({
      code: "required",
      path: `${path}.parts`,
      message: "A link needs geometry primitives or realistic parts.",
      received: undefined,
    });
  }
  if (hasGeometry) {
    if (!Array.isArray(value.geometry)) {
      issues.push({
        code: "invalid_type",
        path: `${path}.geometry`,
        message: "Expected an array of geometry primitives.",
        received: value.geometry,
      });
    } else {
      if (value.geometry.length < 1 || value.geometry.length > ROBOTICS_LIMITS.maxGeometryPerLink) {
        issues.push({
          code: "invalid_value",
          path: `${path}.geometry`,
          message: `Expected between 1 and ${ROBOTICS_LIMITS.maxGeometryPerLink} geometry primitives.`,
          received: value.geometry.length,
        });
      }
      value.geometry.forEach((geometry, index) => {
        validateGeometry(geometry, `${path}.geometry[${index}]`, issues);
      });
      geometryCount = value.geometry.length;
    }
  }
  if (hasParts) {
    if (!Array.isArray(value.parts)) {
      issues.push({
        code: "invalid_type",
        path: `${path}.parts`,
        message: "Expected an array of hardware parts.",
        received: value.parts,
      });
    } else {
      if (value.parts.length < 1 || value.parts.length > ROBOTICS_LIMITS.maxPartsPerLink) {
        issues.push({
          code: "invalid_value",
          path: `${path}.parts`,
          message: `Expected between 1 and ${ROBOTICS_LIMITS.maxPartsPerLink} hardware parts.`,
          received: value.parts.length,
        });
      }
      value.parts.forEach((part, index) => {
        validatePart(part, `${path}.parts[${index}]`, issues);
      });
      partCount = Array.isArray(value.parts) ? value.parts.length : 0;
    }
  }
  return { geometryCount, partCount, id };
}

function validateJoint(
  value: unknown,
  path: string,
  issues: RoboticsValidationIssue[],
  seenIds: Set<string>,
): { id?: string; parentLinkId?: string; childLinkId?: string } {
  if (!isRecord(value)) {
    issues.push({
      code: "invalid_type",
      path,
      message: "Expected a joint object.",
      received: value,
    });
    return {};
  }
  rejectUnknownKeys(
    value,
    ["id", "name", "type", "parentLinkId", "childLinkId", "origin", "axis", "limits", "homeDeg", "actuator", "servoHardware"],
    path,
    issues,
  );
  let id: string | undefined;
  if (validateSlug(value.id, `${path}.id`, issues)) {
    if (seenIds.has(value.id)) {
      issues.push({
        code: "invalid_value",
        path: `${path}.id`,
        message: "Duplicate joint identifier.",
        received: value.id,
      });
    } else {
      seenIds.add(value.id);
      id = value.id;
    }
  }
  validateName(value.name, `${path}.name`, ROBOTICS_LIMITS.maxJointNameLength, issues);
  if (value.type !== "revolute") {
    issues.push({
      code: value.type === undefined ? "required" : "invalid_value",
      path: `${path}.type`,
      message: 'Expected joint type "revolute".',
      received: value.type,
    });
  }
  const parentLinkId = validateSlug(value.parentLinkId, `${path}.parentLinkId`, issues, COMPONENT_ID, 64)
    ? (value.parentLinkId as string)
    : undefined;
  const childLinkId = validateSlug(value.childLinkId, `${path}.childLinkId`, issues, COMPONENT_ID, 64)
    ? (value.childLinkId as string)
    : undefined;
  if (parentLinkId !== undefined && childLinkId !== undefined && parentLinkId === childLinkId) {
    issues.push({
      code: "invalid_value",
      path: `${path}.childLinkId`,
      message: "A joint cannot connect a link to itself.",
      received: childLinkId,
    });
  }
  if (!validateVec3(value.origin, `${path}.origin`, issues, { maxAbs: ROBOTICS_LIMITS.maxCoordinateMeters })) {
    // issues already recorded
  }
  validateVec3(value.axis, `${path}.axis`, issues, { maxAbs: 1, nonZero: true });

  let limitsValid = false;
  let minDeg = 0;
  let maxDeg = 0;
  if (!isRecord(value.limits)) {
    issues.push({
      code: value.limits === undefined ? "required" : "invalid_type",
      path: `${path}.limits`,
      message: "Expected a { minDeg, maxDeg } object.",
      received: value.limits,
    });
  } else {
    rejectUnknownKeys(value.limits, ["minDeg", "maxDeg"], `${path}.limits`, issues);
    const limits = value.limits;
    const rawMin = limits.minDeg;
    const rawMax = limits.maxDeg;
    const minOk = isFiniteNumber(rawMin)
      && rawMin >= ROBOTICS_LIMITS.minLimitDeg
      && rawMin <= ROBOTICS_LIMITS.maxLimitDeg;
    const maxOk = isFiniteNumber(rawMax)
      && rawMax >= ROBOTICS_LIMITS.minLimitDeg
      && rawMax <= ROBOTICS_LIMITS.maxLimitDeg;
    if (!minOk) {
      issues.push({
        code: rawMin === undefined ? "required" : isFiniteNumber(rawMin) ? "invalid_value" : "invalid_type",
        path: `${path}.limits.minDeg`,
        message: `Expected a finite number between ${ROBOTICS_LIMITS.minLimitDeg} and ${ROBOTICS_LIMITS.maxLimitDeg}.`,
        received: rawMin,
      });
    }
    if (!maxOk) {
      issues.push({
        code: rawMax === undefined ? "required" : isFiniteNumber(rawMax) ? "invalid_value" : "invalid_type",
        path: `${path}.limits.maxDeg`,
        message: `Expected a finite number between ${ROBOTICS_LIMITS.minLimitDeg} and ${ROBOTICS_LIMITS.maxLimitDeg}.`,
        received: rawMax,
      });
    }
    if (minOk && maxOk) {
      const minValue = rawMin as number;
      const maxValue = rawMax as number;
      if (minValue >= maxValue) {
        issues.push({
          code: "invalid_value",
          path: `${path}.limits`,
          message: "minDeg must be less than maxDeg.",
          received: limits,
        });
      } else if (maxValue - minValue > ROBOTICS_LIMITS.maxLimitSpanDeg) {
        issues.push({
          code: "invalid_value",
          path: `${path}.limits`,
          message: `Joint range must not exceed ${ROBOTICS_LIMITS.maxLimitSpanDeg} degrees.`,
          received: limits,
        });
      } else {
        limitsValid = true;
        minDeg = minValue;
        maxDeg = maxValue;
      }
    }
  }

  const rawHome = value.homeDeg;
  const homeOk = isFiniteNumber(rawHome)
    && rawHome >= ROBOTICS_LIMITS.minLimitDeg
    && rawHome <= ROBOTICS_LIMITS.maxLimitDeg;
  if (!homeOk) {
    issues.push({
      code: rawHome === undefined ? "required" : isFiniteNumber(rawHome) ? "invalid_value" : "invalid_type",
      path: `${path}.homeDeg`,
      message: "Expected a finite home angle in degrees within the allowed range.",
      received: rawHome,
    });
  } else if (limitsValid) {
    const homeValue = rawHome as number;
    if (homeValue < minDeg || homeValue > maxDeg) {
      issues.push({
        code: "invalid_value",
        path: `${path}.homeDeg`,
        message: "homeDeg must be within the joint limits.",
        received: rawHome,
      });
    }
  }

  if (value.actuator !== undefined) {
    if (!isRecord(value.actuator)) {
      issues.push({
        code: "invalid_type",
        path: `${path}.actuator`,
        message: "Expected an actuator binding object.",
        received: value.actuator,
      });
    } else {
      const actuator = value.actuator;
      rejectUnknownKeys(actuator, ["componentId", "direction", "offsetDeg"], `${path}.actuator`, issues);
      validateSlug(actuator.componentId, `${path}.actuator.componentId`, issues, COMPONENT_ID, 64);
      if (actuator.direction !== 1 && actuator.direction !== -1) {
        issues.push({
          code: actuator.direction === undefined ? "required" : "invalid_value",
          path: `${path}.actuator.direction`,
          message: "Expected direction 1 or -1.",
          received: actuator.direction,
        });
      }
      if (!isFiniteNumber(actuator.offsetDeg)) {
        issues.push({
          code: actuator.offsetDeg === undefined ? "required" : "invalid_type",
          path: `${path}.actuator.offsetDeg`,
          message: "Expected a finite offset angle in degrees.",
          received: actuator.offsetDeg,
        });
      } else if (Math.abs(actuator.offsetDeg) > ROBOTICS_LIMITS.maxOffsetDeg) {
        issues.push({
          code: "invalid_value",
          path: `${path}.actuator.offsetDeg`,
          message: `offsetDeg must be within ±${ROBOTICS_LIMITS.maxOffsetDeg}.`,
          received: actuator.offsetDeg,
        });
      }
    }
  }

  validateServoHardware(value.servoHardware, `${path}.servoHardware`, issues);

  return { id, parentLinkId, childLinkId };
}

/** Validate the kinematic robot tree (links/joints connectivity). */
function validateTree(
  links: ReadonlyArray<{ id: string }>,
  joints: ReadonlyArray<{ id: string; parentLinkId: string; childLinkId: string }>,
  issues: RoboticsValidationIssue[],
) {
  const linkIds = new Set(links.map((link) => link.id));
  const childOfJoint = new Map<string, string>();
  for (const joint of joints) {
    for (const key of ["parentLinkId", "childLinkId"] as const) {
      const linkId = joint[key];
      if (linkIds.size && !linkIds.has(linkId)) {
        issues.push({
          code: "invalid_value",
          path: "$.joints",
          message: `Joint "${joint.id}" references unknown link "${linkId}".`,
          received: linkId,
        });
      }
    }
    if (childOfJoint.has(joint.childLinkId)) {
      issues.push({
        code: "invalid_value",
        path: "$.joints",
        message: `Link "${joint.childLinkId}" is the child of more than one joint (joint "${joint.id}").`,
        received: joint.childLinkId,
      });
    } else {
      childOfJoint.set(joint.childLinkId, joint.id);
    }
  }
  if (linkIds.size === 0) return;
  const roots = links.filter((link) => !childOfJoint.has(link.id));
  if (roots.length !== 1) {
    issues.push({
      code: "invalid_value",
      path: "$.links",
      message: `Expected exactly one root link; found ${roots.length}.`,
      received: roots.map((link) => link.id),
    });
    if (roots.length === 0) return;
  }
  const children = new Map<string, string[]>();
  for (const joint of joints) {
    if (childOfJoint.get(joint.childLinkId) !== joint.id) continue;
    const list = children.get(joint.parentLinkId) ?? [];
    list.push(joint.childLinkId);
    children.set(joint.parentLinkId, list);
  }
  const visited = new Set<string>();
  const stack = [roots[0].id];
  while (stack.length) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const child of children.get(id) ?? []) {
      if (visited.has(child)) {
        issues.push({
          code: "invalid_value",
          path: "$.joints",
          message: `Link "${child}" is reachable through more than one path (cycle or duplicate parent).`,
          received: child,
        });
      } else {
        stack.push(child);
      }
    }
  }
  const unreachable = links.filter((link) => !visited.has(link.id)).map((link) => link.id);
  if (unreachable.length) {
    issues.push({
      code: "invalid_value",
      path: "$.links",
      message: `Links are not connected to the root: ${unreachable.join(", ")}.`,
      received: unreachable,
    });
  }
}

/** Structural validation of a robotics project (no circuit semantics). */
export function safeParseRoboticsProject(value: unknown): RoboticsParseResult {
  const issues: RoboticsValidationIssue[] = [];
  if (!isRecord(value)) {
    return {
      success: false,
      issues: [{
        code: "invalid_type",
        path: "$",
        message: "Expected a robotics project object.",
        received: value,
      }],
    };
  }
  rejectUnknownKeys(value, ["schemaVersion", "name", "links", "joints"], "$", issues);
  if (value.schemaVersion !== ROBOTICS_SCHEMA_VERSION) {
    issues.push({
      code: typeof value.schemaVersion === "number" ? "unsupported_version" : value.schemaVersion === undefined ? "required" : "invalid_type",
      path: "$.schemaVersion",
      message: `Expected schema version ${ROBOTICS_SCHEMA_VERSION}.`,
      received: value.schemaVersion,
    });
  }
  validateName(value.name, "$.name", ROBOTICS_LIMITS.maxNameLength, issues);

  const links: Array<{ id: string }> = [];
  const seenLinkIds = new Set<string>();
  let totalGeometry = 0;
  let totalParts = 0;
  if (!Array.isArray(value.links)) {
    issues.push({
      code: value.links === undefined ? "required" : "invalid_type",
      path: "$.links",
      message: "Expected an array of links.",
      received: value.links,
    });
  } else {
    if (value.links.length < 1 || value.links.length > ROBOTICS_LIMITS.maxLinks) {
      issues.push({
        code: "invalid_value",
        path: "$.links",
        message: `Expected between 1 and ${ROBOTICS_LIMITS.maxLinks} links.`,
        received: value.links.length,
      });
    }
    value.links.forEach((link, index) => {
      const result = validateLink(link, `$.links[${index}]`, issues, seenLinkIds);
      totalGeometry += result.geometryCount;
      totalParts += result.partCount;
      if (result.id) links.push({ id: result.id });
    });
  }
  if (totalGeometry > ROBOTICS_LIMITS.maxTotalGeometry) {
    issues.push({
      code: "invalid_value",
      path: "$.links",
      message: `Total geometry primitives must not exceed ${ROBOTICS_LIMITS.maxTotalGeometry}.`,
      received: totalGeometry,
    });
  }
  if (totalParts > ROBOTICS_LIMITS.maxTotalParts) {
    issues.push({
      code: "invalid_value",
      path: "$.links",
      message: `Total hardware parts must not exceed ${ROBOTICS_LIMITS.maxTotalParts}.`,
      received: totalParts,
    });
  }

  const joints: Array<{ id: string; parentLinkId: string; childLinkId: string }> = [];
  const seenJointIds = new Set<string>();
  if (!Array.isArray(value.joints)) {
    issues.push({
      code: value.joints === undefined ? "required" : "invalid_type",
      path: "$.joints",
      message: "Expected an array of joints.",
      received: value.joints,
    });
  } else {
    if (value.joints.length > ROBOTICS_LIMITS.maxJoints) {
      issues.push({
        code: "invalid_value",
        path: "$.joints",
        message: `At most ${ROBOTICS_LIMITS.maxJoints} joints are allowed.`,
        received: value.joints.length,
      });
    }
    value.joints.forEach((joint, index) => {
      const result = validateJoint(joint, `$.joints[${index}]`, issues, seenJointIds);
      if (result.id && result.parentLinkId && result.childLinkId) {
        joints.push({ id: result.id, parentLinkId: result.parentLinkId, childLinkId: result.childLinkId });
      }
    });
  }

  if (Array.isArray(value.links) && Array.isArray(value.joints)) {
    validateTree(links, joints, issues);
  }

  if (issues.length > 0) return { success: false, issues };
  return { success: true, data: value as unknown as RoboticsProject };
}

/** Deep clone a validated robotics project (plain JSON data). */
export function cloneRoboticsProject(project: RoboticsProject): RoboticsProject {
  return JSON.parse(JSON.stringify(project)) as RoboticsProject;
}
