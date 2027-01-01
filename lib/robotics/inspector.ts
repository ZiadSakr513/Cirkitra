import { ROBOTICS_COMPILE_DEFAULTS } from "./compiler.ts";
import { isMaterialId, MATERIAL_IDS, type MaterialId } from "./materials.ts";
import { computeLinkPhysical, defaultPartMaterial } from "./parts.ts";
import {
  ROBOTICS_LIMITS,
  safeParseRoboticsProject,
  type RoboticsProject,
  type RobotJoint,
  type RobotLink,
} from "./schema.ts";
import { isServoModelId, resolveServoSpec, type EffectiveServoSpec, type ServoModelId } from "./servos.ts";

export type InspectorChangeResult =
  | { ok: true; robot: RoboticsProject; changed: boolean }
  | { ok: false; error: string };

const EPSILON = 1e-9;

function fail(error: string): InspectorChangeResult {
  return { ok: false, error };
}

function unchanged(robot: RoboticsProject): InspectorChangeResult {
  return { ok: true, robot, changed: false };
}

function finalize(robot: RoboticsProject, candidate: RoboticsProject, changed: boolean): InspectorChangeResult {
  if (!changed) return { ok: true, robot, changed: false };
  const parsed = safeParseRoboticsProject(candidate);
  if (!parsed.success) {
    const details = parsed.issues.slice(0, 3).map((issue) => `${issue.path}: ${issue.message}`).join("; ");
    return fail(`Invalid robot change: ${details}`);
  }
  return { ok: true, robot: parsed.data, changed: true };
}

function nearlyEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(EPSILON, Math.max(Math.abs(a), Math.abs(b)) * 1e-12);
}

export function derivedLinkMassKg(link: RobotLink, meshAssets?: RoboticsProject["meshAssets"]): number {
  return computeLinkPhysical({ ...link, massKg: undefined }, meshAssets).massKg;
}

export function effectiveLinkMassKg(link: RobotLink, meshAssets?: RoboticsProject["meshAssets"]): number {
  return link.massKg ?? derivedLinkMassKg(link, meshAssets);
}

export function derivedLinkFriction(link: RobotLink, meshAssets?: RoboticsProject["meshAssets"]): number {
  return computeLinkPhysical({ ...link, friction: undefined }, meshAssets).friction;
}

export function effectiveLinkFriction(link: RobotLink, meshAssets?: RoboticsProject["meshAssets"]): number {
  return link.friction ?? derivedLinkFriction(link, meshAssets);
}

export function linkMaterials(link: RobotLink): MaterialId[] {
  return [...new Set(link.parts.map((part) => part.material ?? defaultPartMaterial(part)))];
}

/** Common material when every part in the link uses the same effective material. */
export function commonLinkMaterial(link: RobotLink): MaterialId | undefined {
  const materials = linkMaterials(link);
  return materials.length === 1 ? materials[0] : undefined;
}

export function jointServoModel(joint: RobotJoint): ServoModelId {
  return joint.actuator?.servoModel ?? "generic";
}

export function effectiveJointServoSpec(joint: RobotJoint): EffectiveServoSpec | null {
  const actuator = joint.actuator;
  if (!actuator) return null;
  return resolveServoSpec(actuator.servoModel ?? "generic", {
    maxTorqueNm: actuator.maxTorqueNm,
    maxSpeedDegPerSec: actuator.maxSpeedDegPerSec,
  });
}

export function effectiveJointDamping(joint: RobotJoint): number {
  return joint.damping ?? ROBOTICS_COMPILE_DEFAULTS.defaultDamping;
}

export function commitLinkMaterial(
  robot: RoboticsProject,
  linkId: string,
  material: MaterialId | string,
): InspectorChangeResult {
  if (!isMaterialId(material)) {
    return fail(`Material must be one of: ${MATERIAL_IDS.join(", ")}.`);
  }
  const link = robot.links.find((candidate) => candidate.id === linkId);
  if (!link) return fail(`Unknown link "${linkId}".`);
  if (link.parts.every((part) => (part.material ?? defaultPartMaterial(part)) === material)) {
    return unchanged(robot);
  }
  const candidate = structuredClone(robot);
  const nextLink = candidate.links.find((item) => item.id === linkId)!;
  for (const part of nextLink.parts) part.material = material;
  return finalize(robot, candidate, true);
}

/** Set or clear (null) a link's mass override in kg. */
export function commitLinkMass(
  robot: RoboticsProject,
  linkId: string,
  massKg: number | null,
): InspectorChangeResult {
  const link = robot.links.find((candidate) => candidate.id === linkId);
  if (!link) return fail(`Unknown link "${linkId}".`);
  const derived = derivedLinkMassKg(link);
  const clear = massKg === null || (typeof massKg === "number" && Number.isFinite(massKg) && nearlyEqual(massKg, derived));
  if (clear) {
    if (link.massKg === undefined) return unchanged(robot);
    const candidate = structuredClone(robot);
    delete candidate.links.find((item) => item.id === linkId)!.massKg;
    return finalize(robot, candidate, true);
  }
  if (typeof massKg !== "number" || !Number.isFinite(massKg) || massKg <= 0 || massKg > ROBOTICS_LIMITS.maxMassKg) {
    return fail(`Mass must be a positive number no greater than ${ROBOTICS_LIMITS.maxMassKg} kg.`);
  }
  if (link.massKg !== undefined && nearlyEqual(link.massKg, massKg)) return unchanged(robot);
  const candidate = structuredClone(robot);
  candidate.links.find((item) => item.id === linkId)!.massKg = massKg;
  return finalize(robot, candidate, true);
}

/** Set or clear (null) a link's friction override. */
export function commitLinkFriction(
  robot: RoboticsProject,
  linkId: string,
  friction: number | null,
): InspectorChangeResult {
  const link = robot.links.find((candidate) => candidate.id === linkId);
  if (!link) return fail(`Unknown link "${linkId}".`);
  const derived = derivedLinkFriction(link);
  const clear = friction === null || (typeof friction === "number" && Number.isFinite(friction) && nearlyEqual(friction, derived));
  if (clear) {
    if (link.friction === undefined) return unchanged(robot);
    const candidate = structuredClone(robot);
    delete candidate.links.find((item) => item.id === linkId)!.friction;
    return finalize(robot, candidate, true);
  }
  if (typeof friction !== "number" || !Number.isFinite(friction) || friction < 0 || friction > ROBOTICS_LIMITS.maxFriction) {
    return fail(`Friction must be a number between 0 and ${ROBOTICS_LIMITS.maxFriction}.`);
  }
  if (link.friction !== undefined && nearlyEqual(link.friction, friction)) return unchanged(robot);
  const candidate = structuredClone(robot);
  candidate.links.find((item) => item.id === linkId)!.friction = friction;
  return finalize(robot, candidate, true);
}

export function commitJointLimits(
  robot: RoboticsProject,
  jointId: string,
  minDeg: number,
  maxDeg: number,
): InspectorChangeResult {
  const joint = robot.joints.find((candidate) => candidate.id === jointId);
  if (!joint) return fail(`Unknown joint "${jointId}".`);
  if (joint.type !== "revolute") return fail("Only revolute joint limits are editable here.");
  if (!Number.isFinite(minDeg) || !Number.isFinite(maxDeg)) {
    return fail("Joint limits must be finite numbers.");
  }
  if (minDeg < ROBOTICS_LIMITS.minLimitDeg || maxDeg > ROBOTICS_LIMITS.maxLimitDeg) {
    return fail(`Joint limits must stay between ${ROBOTICS_LIMITS.minLimitDeg}° and ${ROBOTICS_LIMITS.maxLimitDeg}°.`);
  }
  if (minDeg >= maxDeg) return fail("Minimum limit must be less than maximum limit.");
  if (maxDeg - minDeg > ROBOTICS_LIMITS.maxLimitSpanDeg + EPSILON) {
    return fail(`Joint limit span cannot exceed ${ROBOTICS_LIMITS.maxLimitSpanDeg}°.`);
  }
  if (joint.homeDeg < minDeg - 1e-6 || joint.homeDeg > maxDeg + 1e-6) {
    return fail(`Home angle ${joint.homeDeg}° must stay within the new limits [${minDeg}°, ${maxDeg}°]. Change home first or include it in the range.`);
  }
  if (nearlyEqual(joint.limits.minDeg, minDeg) && nearlyEqual(joint.limits.maxDeg, maxDeg)) {
    return unchanged(robot);
  }
  const candidate = structuredClone(robot);
  const nextJoint = candidate.joints.find((item) => item.id === jointId)!;
  if (nextJoint.type !== "revolute") return fail("Only revolute joint limits are editable here.");
  nextJoint.limits = { minDeg, maxDeg };
  return finalize(robot, candidate, true);
}

export function commitJointHome(
  robot: RoboticsProject,
  jointId: string,
  homeDeg: number,
): InspectorChangeResult {
  const joint = robot.joints.find((candidate) => candidate.id === jointId);
  if (!joint) return fail(`Unknown joint "${jointId}".`);
  if (joint.type === "prismatic") return fail("Only angular joint home angles are editable here.");
  if (!Number.isFinite(homeDeg)) return fail("Home angle must be a finite number.");
  if (joint.type === "revolute" && (homeDeg < joint.limits.minDeg - 1e-6 || homeDeg > joint.limits.maxDeg + 1e-6)) {
    return fail(`Home angle must lie within [${joint.limits.minDeg}°, ${joint.limits.maxDeg}°].`);
  }
  if (nearlyEqual(joint.homeDeg, homeDeg)) return unchanged(robot);
  const candidate = structuredClone(robot);
  const nextJoint = candidate.joints.find((item) => item.id === jointId)!;
  if (nextJoint.type !== "prismatic") nextJoint.homeDeg = homeDeg;
  return finalize(robot, candidate, true);
}

/** Set or clear (null) a joint's damping override. */
export function commitJointDamping(
  robot: RoboticsProject,
  jointId: string,
  damping: number | null,
): InspectorChangeResult {
  const joint = robot.joints.find((candidate) => candidate.id === jointId);
  if (!joint) return fail(`Unknown joint "${jointId}".`);
  const defaultDamping = ROBOTICS_COMPILE_DEFAULTS.defaultDamping;
  const clear = damping === null || (typeof damping === "number" && Number.isFinite(damping) && nearlyEqual(damping, defaultDamping));
  if (clear) {
    if (joint.damping === undefined) return unchanged(robot);
    const candidate = structuredClone(robot);
    delete candidate.joints.find((item) => item.id === jointId)!.damping;
    return finalize(robot, candidate, true);
  }
  if (typeof damping !== "number" || !Number.isFinite(damping) || damping < 0 || damping > ROBOTICS_LIMITS.maxDamping) {
    return fail(`Damping must be a number between 0 and ${ROBOTICS_LIMITS.maxDamping}.`);
  }
  if (joint.damping !== undefined && nearlyEqual(joint.damping, damping)) return unchanged(robot);
  const candidate = structuredClone(robot);
  candidate.joints.find((item) => item.id === jointId)!.damping = damping;
  return finalize(robot, candidate, true);
}

/** Switch the joint's servo model and reset torque/speed overrides to that model's ratings. */
export function commitServoModel(
  robot: RoboticsProject,
  jointId: string,
  model: ServoModelId | string,
): InspectorChangeResult {
  if (!isServoModelId(model)) return fail(`Servo model must be one of: sg90, mg996r, generic.`);
  const joint = robot.joints.find((candidate) => candidate.id === jointId);
  if (!joint?.actuator) return fail(`Joint "${jointId}" has no actuator binding.`);
  if (jointServoModel(joint) === model) return unchanged(robot);
  const candidate = structuredClone(robot);
  const actuator = candidate.joints.find((item) => item.id === jointId)!.actuator!;
  actuator.servoModel = model;
  delete actuator.maxTorqueNm;
  delete actuator.maxSpeedDegPerSec;
  return finalize(robot, candidate, true);
}

/** Set or clear (null) the joint's max torque override in N·m. */
export function commitServoMaxTorque(
  robot: RoboticsProject,
  jointId: string,
  maxTorqueNm: number | null,
): InspectorChangeResult {
  const joint = robot.joints.find((candidate) => candidate.id === jointId);
  if (!joint?.actuator) return fail(`Joint "${jointId}" has no actuator binding.`);
  const rated = resolveServoSpec(jointServoModel(joint)).maxTorqueNm;
  const clear = maxTorqueNm === null || (typeof maxTorqueNm === "number" && Number.isFinite(maxTorqueNm) && nearlyEqual(maxTorqueNm, rated));
  if (clear) {
    if (joint.actuator.maxTorqueNm === undefined) return unchanged(robot);
    const candidate = structuredClone(robot);
    delete candidate.joints.find((item) => item.id === jointId)!.actuator!.maxTorqueNm;
    return finalize(robot, candidate, true);
  }
  if (typeof maxTorqueNm !== "number" || !Number.isFinite(maxTorqueNm) || maxTorqueNm <= 0 || maxTorqueNm > ROBOTICS_LIMITS.maxTorqueNm) {
    return fail(`Max torque must be a positive number no greater than ${ROBOTICS_LIMITS.maxTorqueNm} N·m.`);
  }
  if (joint.actuator.maxTorqueNm !== undefined && nearlyEqual(joint.actuator.maxTorqueNm, maxTorqueNm)) {
    return unchanged(robot);
  }
  const candidate = structuredClone(robot);
  candidate.joints.find((item) => item.id === jointId)!.actuator!.maxTorqueNm = maxTorqueNm;
  return finalize(robot, candidate, true);
}

/** Set or clear (null) the joint's no-load speed override in deg/s. */
export function commitServoMaxSpeed(
  robot: RoboticsProject,
  jointId: string,
  maxSpeedDegPerSec: number | null,
): InspectorChangeResult {
  const joint = robot.joints.find((candidate) => candidate.id === jointId);
  if (!joint?.actuator) return fail(`Joint "${jointId}" has no actuator binding.`);
  const rated = resolveServoSpec(jointServoModel(joint)).noLoadSpeedDegPerSec;
  const clear = maxSpeedDegPerSec === null
    || (typeof maxSpeedDegPerSec === "number" && Number.isFinite(maxSpeedDegPerSec) && nearlyEqual(maxSpeedDegPerSec, rated));
  if (clear) {
    if (joint.actuator.maxSpeedDegPerSec === undefined) return unchanged(robot);
    const candidate = structuredClone(robot);
    delete candidate.joints.find((item) => item.id === jointId)!.actuator!.maxSpeedDegPerSec;
    return finalize(robot, candidate, true);
  }
  if (typeof maxSpeedDegPerSec !== "number" || !Number.isFinite(maxSpeedDegPerSec) || maxSpeedDegPerSec <= 0 || maxSpeedDegPerSec > ROBOTICS_LIMITS.maxSpeedDegPerSec) {
    return fail(`Max speed must be a positive number no greater than ${ROBOTICS_LIMITS.maxSpeedDegPerSec}°/s.`);
  }
  if (joint.actuator.maxSpeedDegPerSec !== undefined && nearlyEqual(joint.actuator.maxSpeedDegPerSec, maxSpeedDegPerSec)) {
    return unchanged(robot);
  }
  const candidate = structuredClone(robot);
  candidate.joints.find((item) => item.id === jointId)!.actuator!.maxSpeedDegPerSec = maxSpeedDegPerSec;
  return finalize(robot, candidate, true);
}

const SENSOR_COMPONENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** Bind a physical joint angle to a circuit angle sensor component. */
export function commitAddSensor(
  robot: RoboticsProject,
  jointId: string,
  componentId: string,
): InspectorChangeResult {
  if (!robot.joints.some((joint) => joint.id === jointId)) {
    return fail(`Unknown joint "${jointId}".`);
  }
  if (
    componentId.length === 0
    || componentId.length > ROBOTICS_LIMITS.maxComponentIdLength
    || !SENSOR_COMPONENT_ID_PATTERN.test(componentId)
  ) {
    return fail("Sensor component id must use letters, digits, _ or -.");
  }
  const existing = robot.sensors?.find((sensor) => sensor.jointId === jointId);
  if (existing) {
    return existing.componentId === componentId
      ? unchanged(robot)
      : fail(`Joint "${jointId}" already uses sensor "${existing.componentId}". Remove it first.`);
  }
  const componentOwner = robot.sensors?.find((sensor) => sensor.componentId === componentId);
  if (componentOwner) {
    return fail(`Sensor "${componentId}" is already bound to joint "${componentOwner.jointId}".`);
  }
  if ((robot.sensors?.length ?? 0) >= ROBOTICS_LIMITS.maxJoints) {
    return fail(`A robot may contain at most ${ROBOTICS_LIMITS.maxJoints} sensor bindings.`);
  }
  const candidate = structuredClone(robot);
  candidate.sensors = [...(candidate.sensors ?? []), { componentId, jointId }];
  return finalize(robot, candidate, true);
}

/** Remove the feedback sensor bound to a joint. */
export function commitRemoveSensor(
  robot: RoboticsProject,
  jointId: string,
): InspectorChangeResult {
  const sensors = robot.sensors ?? [];
  if (!sensors.some((sensor) => sensor.jointId === jointId)) return unchanged(robot);
  const candidate = structuredClone(robot);
  candidate.sensors = sensors.filter((sensor) => sensor.jointId !== jointId);
  if (candidate.sensors.length === 0) delete candidate.sensors;
  return finalize(robot, candidate, true);
}
