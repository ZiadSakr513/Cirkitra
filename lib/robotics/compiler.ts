import { vecScale } from "./math.ts";
import {
  computeLinkPhysical,
  partCollisionShapes,
  type InertiaTensor,
  type LinkPhysical,
  type RobotPhysicalSummary,
} from "./parts.ts";
import {
  ROBOTICS_SCHEMA_VERSION,
  RoboticsValidationError,
  prismaticActuatorMapping,
  safeParseRoboticsProject,
  type RoboticsProject,
  type RobotJoint,
  type RobotJointType,
  type Vec3,
} from "./schema.ts";
import { resolveServoSpec, type EffectiveServoSpec, type ServoModelId } from "./servos.ts";

export const ROBOTICS_COMPILE_DEFAULTS = {
  timeStepSeconds: 0.001,
  gravity: -9.81,
  floorFriction: 0.8,
  contactFrictionHz: 0.005,
  contactFrictionRoll: 0.0001,
  defaultDamping: 0.02,
  defaultArmature: 0.005,
  defaultFrictionLoss: 0.005,
  robotContype: 2,
  robotConaffinity: 1,
  // The fixed root (base) collides with non-adjacent moving links so arms
  // cannot pass through their own base; adjacent robot links stay
  // non-colliding (clevis hubs intentionally overlap their brackets).
  baseContype: 3,
  baseConaffinity: 3,
  floorContype: 1,
  floorConaffinity: 2,
} as const;

export interface CompileRobotOptions {
  timeStepSeconds?: number;
  gravity?: number;
  includeFloor?: boolean;
  defaultDamping?: number;
  defaultArmature?: number;
  defaultFrictionLoss?: number;
}

export interface CompiledRobotBody {
  linkId: string;
  /** MJCF body name: `link_<id>`. */
  bodyName: string;
  parentLinkId: string | null;
  jointId: string | null;
  massKg: number;
  centerOfMass: Vec3;
  inertiaKgM2: InertiaTensor;
  friction: number;
  geomNames: string[];
}

export interface CompiledRobotActuator {
  /** Stable index in the MJCF actuator array (data.ctrl index). */
  actuatorIndex: number;
  motorName: string;
  componentId: string;
  direction: 1 | -1;
  offsetDeg: number;
  /** Prismatic joints only: linear travel per servo degree. */
  metersPerDeg: number;
  /** Prismatic joints only: position offset in meters at servo angle 0. */
  offsetMeters: number;
  requestedServoModel: ServoModelId;
  servo: EffectiveServoSpec;
  controlRangeNm: readonly [number, number];
}

export interface CompiledRobotJoint {
  jointId: string;
  displayName: string;
  /** MJCF joint name: `joint_<id>`. */
  jointName: string;
  parentLinkId: string;
  childLinkId: string;
  origin: Vec3;
  normalizedAxis: Vec3;
  jointType: RobotJointType;
  /** Angular limits (revolute only; continuous gets a nominal ±360° view, prismatic 0/0). */
  limitsDeg: { minDeg: number; maxDeg: number };
  /** Linear limits for prismatic joints; null otherwise. */
  limitsMeters: { minMeters: number; maxMeters: number } | null;
  /** Home angle in degrees for angular joints (0 for prismatic). */
  homeDeg: number;
  /** Home position in meters for prismatic joints (0 for angular). */
  homeMeters: number;
  /** Native home value for MuJoCo qpos: radians for angular joints, meters for prismatic. */
  homeValue: number;
  /** Angular home in radians (kept for backwards compatibility; 0 for prismatic). */
  homeRad: number;
  /** Index into MuJoCo qpos. */
  qposIndex: number;
  /** Index into MuJoCo qvel / dof arrays. */
  dofIndex: number;
  damping: number;
  armature: number;
  frictionLoss: number;
  actuator: CompiledRobotActuator | null;
}

export interface RobotCompilationMetadata {
  schemaVersion: number;
  modelName: string;
  timeStepSeconds: number;
  gravity: number;
  floorGeomName: string | null;
  mobile: boolean;
  bodies: CompiledRobotBody[];
  joints: CompiledRobotJoint[];
  keyframeName: string | null;
  /** Home joint angles in radians indexed by qposIndex. */
  homeQposRad: number[];
  totalMassKg: number;
  physical: RobotPhysicalSummary;
}

export interface CompiledRobot {
  xml: string;
  metadata: RobotCompilationMetadata;
}

function formatNumber(value: number, precision = 12): string {
  if (!Number.isFinite(value)) throw new Error("Cannot serialize a non-finite number into MJCF.");
  const rounded = Number(value.toFixed(precision));
  if (Object.is(rounded, -0)) return "0";
  return String(rounded);
}

function escapeXmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function vecText(value: Vec3, precision = 12): string {
  return value.map((component) => formatNumber(component, precision)).join(" ");
}

function quatText(quaternion: readonly [number, number, number, number]): string {
  return quaternion.map((component) => formatNumber(component, 12)).join(" ");
}

function fullInertiaText(inertia: InertiaTensor): string {
  // MJCF fullinertia order: ixx iyy izz ixy ixz iyz
  return [
    inertia.ixx,
    inertia.iyy,
    inertia.izz,
    inertia.ixy,
    inertia.ixz,
    inertia.iyz,
  ]
    .map((value) => formatNumber(value, 12))
    .join(" ");
}

function normalizeAxis(axis: Vec3): Vec3 {
  const length = Math.hypot(axis[0], axis[1], axis[2]);
  if (!(length > 0) || !Number.isFinite(length)) throw new Error("Joint axis must be non-zero.");
  return vecScale(axis, 1 / length) as Vec3;
}

const DEFAULT_SERVO_MODEL: ServoModelId = "generic";

/**
 * Deterministically compile a validated RoboticsProject into MJCF XML plus
 * stable metadata used by the browser physics worker and renderer.
 */
export function compileRobotToMjcf(
  robot: RoboticsProject,
  options: CompileRobotOptions = {},
): CompiledRobot {
  const parsed = safeParseRoboticsProject(robot);
  if (!parsed.success) throw new RoboticsValidationError(parsed.issues);
  const project = parsed.data;

  const timeStepSeconds = options.timeStepSeconds ?? ROBOTICS_COMPILE_DEFAULTS.timeStepSeconds;
  const gravity = options.gravity ?? ROBOTICS_COMPILE_DEFAULTS.gravity;
  const includeFloor = options.includeFloor !== false;
  const defaultDamping = options.defaultDamping ?? ROBOTICS_COMPILE_DEFAULTS.defaultDamping;
  const defaultArmature = options.defaultArmature ?? ROBOTICS_COMPILE_DEFAULTS.defaultArmature;
  const defaultFrictionLoss = options.defaultFrictionLoss ?? ROBOTICS_COMPILE_DEFAULTS.defaultFrictionLoss;
  if (!Number.isFinite(timeStepSeconds) || timeStepSeconds <= 0) {
    throw new Error("timeStepSeconds must be a positive finite number.");
  }
  if (!Number.isFinite(gravity)) throw new Error("gravity must be a finite number.");
  if (!Number.isFinite(defaultDamping) || defaultDamping < 0) throw new Error("defaultDamping must be non-negative.");
  if (!Number.isFinite(defaultArmature) || defaultArmature < 0) throw new Error("defaultArmature must be non-negative.");
  if (!Number.isFinite(defaultFrictionLoss) || defaultFrictionLoss < 0) {
    throw new Error("defaultFrictionLoss must be non-negative.");
  }

  const linkById = new Map(project.links.map((link) => [link.id, link]));
  const jointOrder = new Map(project.joints.map((joint, index) => [joint.id, index]));
  const jointByChild = new Map(project.joints.map((joint) => [joint.childLinkId, joint]));
  const childrenByParent = new Map<string, RobotJoint[]>();
  for (const joint of project.joints) {
    const list = childrenByParent.get(joint.parentLinkId) ?? [];
    list.push(joint);
    childrenByParent.set(joint.parentLinkId, list);
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => (jointOrder.get(a.id) ?? 0) - (jointOrder.get(b.id) ?? 0));
  }
  const rootLinks = project.links.filter((link) => !jointByChild.has(link.id));
  if (rootLinks.length !== 1) {
    // safeParseRoboticsProject already validates the tree, so this is a defensive guard.
    throw new Error(`Robot must have exactly one root link; found ${rootLinks.length}.`);
  }
  const rootLink = rootLinks[0];

  const physicalLinks: Record<string, LinkPhysical> = {};
  let totalMassKg = 0;
  for (const link of project.links) {
    const physical = computeLinkPhysical(link);
    physicalLinks[link.id] = physical;
    totalMassKg += physical.massKg;
  }
  const physical: RobotPhysicalSummary = { totalMassKg, links: physicalLinks };

  const mobile = project.mobile === true;
  const bodies: CompiledRobotBody[] = [];
  const joints: CompiledRobotJoint[] = [];
  const worldLines: string[] = [];
  let qposCursor = mobile ? 7 : 0;
  let dofCursor = mobile ? 6 : 0;
  let actuatorCursor = 0;

  const renderLink = (linkId: string, incomingJoint: RobotJoint | null, depth: number) => {
    const link = linkById.get(linkId);
    if (!link) throw new Error(`Unknown link "${linkId}".`);
    const physicalLink = physicalLinks[linkId];
    const indent = "  ".repeat(depth);
    const childIndent = "  ".repeat(depth + 1);
    const bodyName = `link_${link.id}`;
    const position: Vec3 = incomingJoint ? incomingJoint.origin : [0, 0, 0];

    worldLines.push(`${indent}<body name="${bodyName}" pos="${vecText(position)}">`);
    if (link.id === rootLink.id && mobile) {
      worldLines.push(`${childIndent}<freejoint name="free_root"/>`);
    }

    let jointNameForBody: string | null = null;
    if (incomingJoint) {
      const normalizedAxis = normalizeAxis(incomingJoint.axis);
      const qposIndex = qposCursor;
      const dofIndex = dofCursor;
      qposCursor += 1;
      dofCursor += 1;
      const isPrismatic = incomingJoint.type === "prismatic";
      const homeDeg = isPrismatic ? 0 : incomingJoint.homeDeg;
      const homeMeters = isPrismatic ? incomingJoint.homeMeters : 0;
      const homeRad = isPrismatic ? 0 : (homeDeg * Math.PI) / 180;
      const homeValue = isPrismatic ? homeMeters : homeRad;
      const damping = incomingJoint.damping ?? defaultDamping;
      const armature = incomingJoint.armature ?? defaultArmature;
      const frictionLoss = incomingJoint.frictionLoss ?? defaultFrictionLoss;
      jointNameForBody = `joint_${incomingJoint.id}`;

      let compiledActuator: CompiledRobotActuator | null = null;
      if (incomingJoint.actuator) {
        const binding = incomingJoint.actuator;
        const requestedServoModel = binding.servoModel ?? DEFAULT_SERVO_MODEL;
        const servo = resolveServoSpec(requestedServoModel, {
          maxTorqueNm: binding.maxTorqueNm,
          maxSpeedDegPerSec: binding.maxSpeedDegPerSec,
        });
        const linearMapping = isPrismatic ? prismaticActuatorMapping(binding, homeMeters) : { metersPerDeg: 0, offsetMeters: 0 };
        compiledActuator = {
          actuatorIndex: actuatorCursor,
          motorName: `motor_${incomingJoint.id}`,
          componentId: binding.componentId,
          direction: binding.direction,
          offsetDeg: binding.offsetDeg,
          metersPerDeg: linearMapping.metersPerDeg,
          offsetMeters: linearMapping.offsetMeters,
          requestedServoModel,
          servo,
          controlRangeNm: [-servo.maxTorqueNm, servo.maxTorqueNm],
        };
        actuatorCursor += 1;
      }

      const limitsDeg = incomingJoint.type === "continuous"
        ? { minDeg: -360, maxDeg: 360 }
        : incomingJoint.type === "revolute"
          ? { minDeg: incomingJoint.limits.minDeg, maxDeg: incomingJoint.limits.maxDeg }
          : { minDeg: 0, maxDeg: 0 };
      const limitsMeters = incomingJoint.type === "prismatic"
        ? { minMeters: incomingJoint.limits.minMeters, maxMeters: incomingJoint.limits.maxMeters }
        : null;
      joints.push({
        jointId: incomingJoint.id,
        displayName: incomingJoint.name,
        jointName: jointNameForBody,
        parentLinkId: incomingJoint.parentLinkId,
        childLinkId: incomingJoint.childLinkId,
        origin: [...incomingJoint.origin] as Vec3,
        normalizedAxis,
        jointType: incomingJoint.type,
        limitsDeg,
        limitsMeters,
        homeDeg,
        homeMeters,
        homeValue,
        homeRad,
        qposIndex,
        dofIndex,
        damping,
        armature,
        frictionLoss,
        actuator: compiledActuator,
      });

      if (incomingJoint.type === "prismatic") {
        worldLines.push(
          `${childIndent}<joint name="${jointNameForBody}" type="slide" axis="${vecText(normalizedAxis)}" limited="true" range="${formatNumber(incomingJoint.limits.minMeters)} ${formatNumber(incomingJoint.limits.maxMeters)}" damping="${formatNumber(damping)}" armature="${formatNumber(armature)}" frictionloss="${formatNumber(frictionLoss)}"/>`,
        );
      } else if (incomingJoint.type === "continuous") {
        worldLines.push(
          `${childIndent}<joint name="${jointNameForBody}" type="hinge" axis="${vecText(normalizedAxis)}" limited="false" damping="${formatNumber(damping)}" armature="${formatNumber(armature)}" frictionloss="${formatNumber(frictionLoss)}"/>`,
        );
      } else {
        worldLines.push(
          `${childIndent}<joint name="${jointNameForBody}" type="hinge" axis="${vecText(normalizedAxis)}" limited="true" range="${formatNumber(incomingJoint.limits.minDeg)} ${formatNumber(incomingJoint.limits.maxDeg)}" damping="${formatNumber(damping)}" armature="${formatNumber(armature)}" frictionloss="${formatNumber(frictionLoss)}"/>`,
        );
      }
    }

    worldLines.push(
      `${childIndent}<inertial pos="${vecText(physicalLink.centerOfMass)}" mass="${formatNumber(physicalLink.massKg)}" fullinertia="${fullInertiaText(physicalLink.inertiaKgM2)}"/>`,
    );

    const geomNames: string[] = [];
    const parts = link.parts;
    const isRootLink = link.id === rootLink.id;
    const geomContype = isRootLink
      ? ROBOTICS_COMPILE_DEFAULTS.baseContype
      : ROBOTICS_COMPILE_DEFAULTS.robotContype;
    const geomConaffinity = isRootLink
      ? ROBOTICS_COMPILE_DEFAULTS.baseConaffinity
      : ROBOTICS_COMPILE_DEFAULTS.robotConaffinity;
    for (let partIndex = 0; partIndex < parts.length; partIndex += 1) {
      const shapes = partCollisionShapes(parts[partIndex]);
      for (let shapeIndex = 0; shapeIndex < shapes.length; shapeIndex += 1) {
        const shape = shapes[shapeIndex];
        const geomName = `geom_${link.id}_${partIndex}_${shapeIndex}`;
        geomNames.push(geomName);
        const friction = `${formatNumber(physicalLink.friction)} ${formatNumber(ROBOTICS_COMPILE_DEFAULTS.contactFrictionHz)} ${formatNumber(ROBOTICS_COMPILE_DEFAULTS.contactFrictionRoll)}`;
        if (shape.type === "box") {
          worldLines.push(
            `${childIndent}<geom name="${geomName}" type="box" pos="${vecText(shape.origin)}" quat="${quatText(shape.quaternion)}" size="${vecText(vecScale(shape.size, 0.5) as Vec3)}" contype="${geomContype}" conaffinity="${geomConaffinity}" friction="${friction}"/>`,
          );
        } else {
          worldLines.push(
            `${childIndent}<geom name="${geomName}" type="cylinder" pos="${vecText(shape.origin)}" quat="${quatText(shape.quaternion)}" size="${formatNumber(shape.radius)} ${formatNumber(shape.height / 2)}" contype="${geomContype}" conaffinity="${geomConaffinity}" friction="${friction}"/>`,
          );
        }
      }
    }

    bodies.push({
      linkId: link.id,
      bodyName,
      parentLinkId: incomingJoint ? incomingJoint.parentLinkId : null,
      jointId: incomingJoint ? incomingJoint.id : null,
      massKg: physicalLink.massKg,
      centerOfMass: [...physicalLink.centerOfMass] as Vec3,
      inertiaKgM2: { ...physicalLink.inertiaKgM2 },
      friction: physicalLink.friction,
      geomNames,
    });

    const childJoints = childrenByParent.get(link.id) ?? [];
    for (const childJoint of childJoints) {
      renderLink(childJoint.childLinkId, childJoint, depth + 1);
    }
    worldLines.push(`${indent}</body>`);
  };

  renderLink(rootLink.id, null, 2);

  const actuatorLines: string[] = [];
  for (const joint of joints) {
    if (!joint.actuator) continue;
    const limit = joint.actuator.servo.maxTorqueNm;
    actuatorLines.push(
      `    <motor name="${joint.actuator.motorName}" joint="${joint.jointName}" gear="1" ctrllimited="true" ctrlrange="${formatNumber(-limit)} ${formatNumber(limit)}"/>`,
    );
  }

  const homeQposRad: number[] = new Array(qposCursor).fill(0);
  if (mobile) homeQposRad[3] = 1;
  for (const joint of joints) homeQposRad[joint.qposIndex] = joint.homeValue;
  const keyframeName = joints.length > 0 || mobile ? "home" : null;

  const lines: string[] = [
    `<mujoco model="${escapeXmlAttribute(project.name)}">`,
    `  <compiler angle="degree" inertiafromgeom="false"/>`,
    `  <option timestep="${formatNumber(timeStepSeconds)}" gravity="0 0 ${formatNumber(gravity)}" integrator="implicitfast"/>`,
    `  <worldbody>`,
  ];

  let floorGeomName: string | null = null;
  if (includeFloor) {
    floorGeomName = "floor";
    lines.push(
      `    <geom name="floor" type="plane" size="2 2 0.1" contype="${ROBOTICS_COMPILE_DEFAULTS.floorContype}" conaffinity="${ROBOTICS_COMPILE_DEFAULTS.floorConaffinity}" friction="${formatNumber(ROBOTICS_COMPILE_DEFAULTS.floorFriction)} ${formatNumber(ROBOTICS_COMPILE_DEFAULTS.contactFrictionHz)} ${formatNumber(ROBOTICS_COMPILE_DEFAULTS.contactFrictionRoll)}"/>`,
    );
  }
  lines.push(...worldLines);
  lines.push(`  </worldbody>`);

  // The first moving link (for example the turret) rides on a bearing on the
  // fixed base; exclude it from the base collision layer so waist rotation
  // stays friction-free while deeper arm links still collide with the base.
  const baseChildJoints = childrenByParent.get(rootLink.id) ?? [];
  if (baseChildJoints.length > 0) {
    lines.push(`  <contact>`);
    for (const joint of baseChildJoints) {
      lines.push(`    <exclude body1="link_${rootLink.id}" body2="link_${joint.childLinkId}"/>`);
    }
    lines.push(`  </contact>`);
  }

  if (actuatorLines.length > 0) {
    lines.push(`  <actuator>`, ...actuatorLines, `  </actuator>`);
  }
  if (keyframeName) {
    lines.push(
      `  <keyframe>`,
      `    <key name="${keyframeName}" qpos="${homeQposRad.map((angle) => formatNumber(angle, 12)).join(" ")}"/>`,
      `  </keyframe>`,
    );
  }
  lines.push(`</mujoco>`);

  const metadata: RobotCompilationMetadata = {
    schemaVersion: ROBOTICS_SCHEMA_VERSION,
    modelName: project.name,
    timeStepSeconds,
    gravity,
    floorGeomName,
    mobile,
    bodies,
    joints,
    keyframeName,
    homeQposRad,
    totalMassKg,
    physical,
  };

  return { xml: `${lines.join("\n")}\n`, metadata };
}
