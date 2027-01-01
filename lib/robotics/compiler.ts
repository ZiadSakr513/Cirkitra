import { computeLinkPoses, poseWorldPoint, poseWorldDirection } from "./kinematics.ts";
import { MATERIALS, type MaterialId } from "./materials.ts";
import { mat3FromEulerDeg, quatFromMat3, vecAdd, vecScale, type Quat } from "./math.ts";
import {
  computeLinkPhysical,
  GRIPPER_JAW_LEVER_ARM_M,
  gripperJawSpecs,
  gripperPalmShape,
  partCollisionShapes,
  resolveGripperDimensions,
  type CollisionShape,
  type InertiaTensor,
  type LinkPhysical,
  type RobotPhysicalSummary,
} from "./parts.ts";
import {
  PROP_DEFAULTS,
  ROBOTICS_SCHEMA_VERSION,
  RoboticsValidationError,
  gripperActuatorKey,
  prismaticActuatorMapping,
  safeParseRoboticsProject,
  type RoboticsProject,
  type RobotConstraintType,
  type RobotJoint,
  type RobotJointType,
  type RobotPart,
  type RobotPropShape,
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

/** Physical jaws compiled for an actuated gripper part. */
export interface CompiledRobotGripper {
  /** Stable key matching gripperActuatorKey(linkId, partIndex). */
  key: string;
  linkId: string;
  partIndex: number;
  /** Jaw body names ordered [negative-Y jaw, positive-Y jaw]. */
  bodyNames: [string, string];
  jointNames: [string, string];
  qposIndices: [number, number];
  dofIndices: [number, number];
  motorNames: [string, string];
  actuatorIndices: [number, number];
  travelMeters: number;
  closedCenterY: number;
  openCenterY: number;
  /** Maximum closing force per jaw at rated servo torque. */
  jawForceLimitN: number;
  /** No-load jaw linear speed per jaw at rated servo speed (m/s). */
  noLoadSpeedMPerSec: number;
  componentId: string;
  requestedServoModel: ServoModelId;
  servo: EffectiveServoSpec;
}

export interface CompiledRobotProp {
  id: string;
  bodyName: string;
  geomName: string;
  shape: RobotPropShape;
  size?: Vec3;
  radius?: number;
  height?: number;
  position: Vec3;
  quaternion: Quat;
  rotationDeg: Vec3;
  massKg: number;
  friction: number;
  fixed: boolean;
  material: MaterialId;
  /** Start of this free prop's 7-value qpos block; null for fixed props. */
  qposIndex: number | null;
}

export interface CompiledRobotConstraint {
  id: string;
  type: RobotConstraintType;
  linkA?: string;
  linkB?: string;
  jointA?: string;
  jointB?: string;
  /** MuJoCo equality element names generated for this constraint. */
  equalityNames: string[];
  /** World-space anchor points at the home pose (one for point/ball, two pin ends for hinge). */
  worldAnchors: Vec3[];
  /** Gear relation in native units: qB = offset + ratio * qA. */
  ratio?: number;
  offset?: number;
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
  /** Actuated gripper jaw bodies/motors, in actuator order. */
  grippers: CompiledRobotGripper[];
  /** Free or fixed world props. */
  props: CompiledRobotProp[];
  /** Declarative closure/gear constraints compiled into equality elements. */
  constraints: CompiledRobotConstraint[];
  keyframeName: string | null;
  /** Home qpos values indexed by qposIndex (joint values, free-root pose, jaw travels, prop poses). */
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
    const physical = computeLinkPhysical(link, project.meshAssets);
    physicalLinks[link.id] = physical;
    totalMassKg += physical.massKg;
  }
  const physical: RobotPhysicalSummary = { totalMassKg, links: physicalLinks };

  const mobile = project.mobile === true;
  const bodies: CompiledRobotBody[] = [];
  const joints: CompiledRobotJoint[] = [];
  const worldLines: string[] = [];
  const assetLines: string[] = [];
  let qposCursor = mobile ? 7 : 0;
  let dofCursor = mobile ? 6 : 0;
  let actuatorCursor = 0;
  const grippers: CompiledRobotGripper[] = [];
  const props: CompiledRobotProp[] = [];
  const motorLines: string[] = [];
  const jawHomeValues: Array<{ index: number; value: number }> = [];

  const registerMotor = (motorName: string, jointName: string, limit: number): number => {
    const index = actuatorCursor;
    actuatorCursor += 1;
    motorLines.push(
      `<motor name="${motorName}" joint="${jointName}" gear="1" ctrllimited="true" ctrlrange="${formatNumber(-limit)} ${formatNumber(limit)}"/>`,
    );
    return index;
  };

  const emitGeom = (
    indent: string,
    geomName: string,
    shape: Exclude<CollisionShape, { type: "convex" }>,
    friction: number,
    contype: number,
    conaffinity: number,
    massKg?: number,
  ) => {
    const frictionText = `${formatNumber(friction)} ${formatNumber(ROBOTICS_COMPILE_DEFAULTS.contactFrictionHz)} ${formatNumber(ROBOTICS_COMPILE_DEFAULTS.contactFrictionRoll)}`;
    const massAttr = massKg !== undefined ? ` mass="${formatNumber(massKg)}"` : "";
    if (shape.type === "box") {
      worldLines.push(
        `${indent}<geom name="${geomName}" type="box" pos="${vecText(shape.origin)}" quat="${quatText(shape.quaternion)}" size="${vecText(vecScale(shape.size, 0.5) as Vec3)}"${massAttr} contype="${contype}" conaffinity="${conaffinity}" friction="${frictionText}"/>`,
      );
    } else {
      worldLines.push(
        `${indent}<geom name="${geomName}" type="cylinder" pos="${vecText(shape.origin)}" quat="${quatText(shape.quaternion)}" size="${formatNumber(shape.radius)} ${formatNumber(shape.height / 2)}"${massAttr} contype="${contype}" conaffinity="${conaffinity}" friction="${frictionText}"/>`,
      );
    }
  };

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
        const motorName = `motor_${incomingJoint.id}`;
        compiledActuator = {
          actuatorIndex: registerMotor(motorName, jointNameForBody, servo.maxTorqueNm),
          motorName,
          componentId: binding.componentId,
          direction: binding.direction,
          offsetDeg: binding.offsetDeg,
          metersPerDeg: linearMapping.metersPerDeg,
          offsetMeters: linearMapping.offsetMeters,
          requestedServoModel,
          servo,
          controlRangeNm: [-servo.maxTorqueNm, servo.maxTorqueNm],
        };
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
    const actuatedGripperParts: Array<{ part: Extract<RobotPart, { kind: "gripper" }>; partIndex: number }> = [];
    for (let partIndex = 0; partIndex < parts.length; partIndex += 1) {
      const part = parts[partIndex];
      if (part.kind === "gripper" && part.actuator) {
        // Actuated grippers compile their jaws as separate sliding bodies; the
        // parent link keeps only the palm so the jaws can pinch objects.
        actuatedGripperParts.push({ part, partIndex });
        const geomName = `geom_${link.id}_${partIndex}_0`;
        geomNames.push(geomName);
        emitGeom(childIndent, geomName, gripperPalmShape(part), physicalLink.friction, geomContype, geomConaffinity);
        continue;
      }
      const shapes = partCollisionShapes(part, project.meshAssets);
      for (let shapeIndex = 0; shapeIndex < shapes.length; shapeIndex += 1) {
        const geomName = `geom_${link.id}_${partIndex}_${shapeIndex}`;
        geomNames.push(geomName);
        const shape = shapes[shapeIndex]!;
        if (shape.type === "convex") {
          const meshName = `mesh_${link.id}_${partIndex}_${shapeIndex}`;
          const vertexText = shape.vertices
            .flatMap((vertex) => [formatNumber(vertex[0], 9), formatNumber(vertex[1], 9), formatNumber(vertex[2], 9)])
            .join(" ");
          assetLines.push(`    <mesh name="${meshName}" vertex="${vertexText}"/>`);
          const frictionText = `${formatNumber(physicalLink.friction)} ${formatNumber(ROBOTICS_COMPILE_DEFAULTS.contactFrictionHz)} ${formatNumber(ROBOTICS_COMPILE_DEFAULTS.contactFrictionRoll)}`;
          worldLines.push(
            `${childIndent}<geom name="${geomName}" type="mesh" mesh="${meshName}" pos="${vecText(shape.origin)}" quat="${quatText(shape.quaternion)}" contype="${geomContype}" conaffinity="${geomConaffinity}" friction="${frictionText}"/>`,
          );
        } else {
          emitGeom(childIndent, geomName, shape, physicalLink.friction, geomContype, geomConaffinity);
        }
      }
    }

    for (const { part, partIndex } of actuatedGripperParts) {
      const actuator = part.actuator!;
      const dims = resolveGripperDimensions(part);
      const requestedServoModel = actuator.servoModel ?? DEFAULT_SERVO_MODEL;
      const servo = resolveServoSpec(requestedServoModel, {});
      const jawForceLimitN = servo.maxTorqueNm / GRIPPER_JAW_LEVER_ARM_M;
      const noLoadSpeedMPerSec = (servo.noLoadSpeedDegPerSec * Math.PI / 180) * GRIPPER_JAW_LEVER_ARM_M;
      const jawSpecs = gripperJawSpecs(part); // [-Y jaw, +Y jaw]
      const key = gripperActuatorKey(link.id, partIndex);
      const baseName = `gripper_${link.id}_${partIndex}`;
      const bodyNames: string[] = [];
      const jointNames: string[] = [];
      const qposIndices: number[] = [];
      const dofIndices: number[] = [];
      const motorNames: string[] = [];
      const actuatorIndices: number[] = [];
      for (const jaw of jawSpecs) {
        const signName = jaw.sign > 0 ? "pos" : "neg";
        const jawBodyName = `${baseName}_jaw_${signName}`;
        const jawJointName = `joint_${jawBodyName}`;
        const jawMotorName = `motor_${jawBodyName}`;
        const jawIndent = `${childIndent}  `;
        const jawQpos = qposCursor;
        const jawDof = dofCursor;
        qposCursor += 1;
        dofCursor += 1;
        const motorIndex = registerMotor(jawMotorName, jawJointName, jawForceLimitN);
        jawHomeValues.push({ index: jawQpos, value: jaw.travel });
        const [jx, jy, jz] = jaw.size;
        const massKg = jaw.massKg;
        const ixx = (massKg * (jy * jy + jz * jz)) / 12;
        const iyy = (massKg * (jx * jx + jz * jz)) / 12;
        const izz = (massKg * (jx * jx + jy * jy)) / 12;
        worldLines.push(
          `${childIndent}<body name="${jawBodyName}" pos="${vecText(jaw.closedOrigin)}" quat="${quatText(jaw.quaternion)}">`,
          `${jawIndent}<joint name="${jawJointName}" type="slide" axis="${vecText(jaw.axis)}" limited="true" range="0 ${formatNumber(jaw.travel)}" damping="0.05" armature="0.002" frictionloss="0.002"/>`,
          `${jawIndent}<inertial pos="0 0 0" mass="${formatNumber(massKg)}" diaginertia="${formatNumber(ixx)} ${formatNumber(iyy)} ${formatNumber(izz)}"/>`,
          `${jawIndent}<geom name="geom_${jawBodyName}" type="box" pos="0 0 0" size="${vecText(vecScale(jaw.size, 0.5) as Vec3)}" contype="${ROBOTICS_COMPILE_DEFAULTS.robotContype}" conaffinity="${ROBOTICS_COMPILE_DEFAULTS.robotConaffinity}" friction="${formatNumber(jaw.friction)} ${formatNumber(ROBOTICS_COMPILE_DEFAULTS.contactFrictionHz)} ${formatNumber(ROBOTICS_COMPILE_DEFAULTS.contactFrictionRoll)}"/>`,
          `${childIndent}</body>`,
        );
        bodyNames.push(jawBodyName);
        jointNames.push(jawJointName);
        qposIndices.push(jawQpos);
        dofIndices.push(jawDof);
        motorNames.push(jawMotorName);
        actuatorIndices.push(motorIndex);
      }
      grippers.push({
        key,
        linkId: link.id,
        partIndex,
        bodyNames: [bodyNames[0], bodyNames[1]],
        jointNames: [jointNames[0], jointNames[1]],
        qposIndices: [qposIndices[0], qposIndices[1]],
        dofIndices: [dofIndices[0], dofIndices[1]],
        motorNames: [motorNames[0], motorNames[1]],
        actuatorIndices: [actuatorIndices[0], actuatorIndices[1]],
        travelMeters: dims.jawTravel,
        closedCenterY: dims.closedCenterY,
        openCenterY: dims.jawCenterY,
        jawForceLimitN,
        noLoadSpeedMPerSec,
        componentId: actuator.componentId,
        requestedServoModel,
        servo,
      });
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

  // World props are emitted after the robot tree so their free-joint qpos
  // blocks (7 values each) follow all robot joints.
  for (const prop of project.props ?? []) {
    const rotationDeg: Vec3 = prop.rotationDeg ? [...prop.rotationDeg] as Vec3 : [0, 0, 0];
    const quaternion = quatFromMat3(mat3FromEulerDeg(rotationDeg));
    const material = prop.material ?? PROP_DEFAULTS.material;
    const friction = prop.friction ?? PROP_DEFAULTS.friction;
    const density = MATERIALS[material].densityKgM3;
    const bodyName = `prop_${prop.id}`;
    const geomName = `geom_prop_${prop.id}`;
    const fixed = prop.fixed === true;
    let volume = 0;
    let sizeAttr: string;
    let typeAttr: string;
    let unitInertia: Vec3;
    if (prop.shape === "box") {
      const size = prop.size!;
      volume = size[0] * size[1] * size[2];
      typeAttr = "box";
      sizeAttr = vecText(vecScale(size, 0.5) as Vec3);
      unitInertia = [
        (size[1] * size[1] + size[2] * size[2]) / 12,
        (size[0] * size[0] + size[2] * size[2]) / 12,
        (size[0] * size[0] + size[1] * size[1]) / 12,
      ];
    } else if (prop.shape === "cylinder") {
      const radius = prop.radius!;
      const height = prop.height!;
      volume = Math.PI * radius * radius * height;
      typeAttr = "cylinder";
      sizeAttr = `${formatNumber(radius)} ${formatNumber(height / 2)}`;
      const side = (3 * radius * radius + height * height) / 12;
      unitInertia = [side, side, (radius * radius) / 2];
    } else {
      const radius = prop.radius!;
      volume = (4 / 3) * Math.PI * radius * radius * radius;
      typeAttr = "sphere";
      sizeAttr = formatNumber(radius);
      const sphereUnit = (2 / 5) * radius * radius;
      unitInertia = [sphereUnit, sphereUnit, sphereUnit];
    }
    const massKg = prop.massKg ?? volume * density;
    const propInertia = vecScale(unitInertia, massKg);
    const propLines: string[] = [
      `  <body name="${bodyName}" pos="${vecText(prop.position)}" quat="${quatText(quaternion)}">`,
    ];
    let qposIndex: number | null = null;
    if (!fixed) {
      qposIndex = qposCursor;
      qposCursor += 7;
      propLines.push(`    <freejoint name="free_${bodyName}"/>`);
    }
    propLines.push(
      `    <inertial pos="0 0 0" mass="${formatNumber(massKg)}" diaginertia="${vecText(propInertia)}"/>`,
      `    <geom name="${geomName}" type="${typeAttr}" pos="0 0 0" size="${sizeAttr}" contype="2" conaffinity="3" friction="${formatNumber(friction)} ${formatNumber(ROBOTICS_COMPILE_DEFAULTS.contactFrictionHz)} ${formatNumber(ROBOTICS_COMPILE_DEFAULTS.contactFrictionRoll)}"/>`,
      `  </body>`,
    );
    worldLines.push(...propLines);
    props.push({
      id: prop.id,
      bodyName,
      geomName,
      shape: prop.shape,
      ...(prop.size ? { size: [...prop.size] as Vec3 } : {}),
      ...(prop.radius !== undefined ? { radius: prop.radius } : {}),
      ...(prop.height !== undefined ? { height: prop.height } : {}),
      position: [...prop.position] as Vec3,
      quaternion,
      rotationDeg,
      massKg,
      friction,
      fixed,
      material,
      qposIndex,
    });
  }

  const homeQposRad: number[] = new Array(qposCursor).fill(0);
  if (mobile) homeQposRad[3] = 1;
  for (const joint of joints) homeQposRad[joint.qposIndex] = joint.homeValue;
  for (const jaw of jawHomeValues) homeQposRad[jaw.index] = jaw.value;
  for (const prop of props) {
    if (prop.qposIndex === null) continue;
    homeQposRad[prop.qposIndex] = prop.position[0];
    homeQposRad[prop.qposIndex + 1] = prop.position[1];
    homeQposRad[prop.qposIndex + 2] = prop.position[2];
    homeQposRad[prop.qposIndex + 3] = prop.quaternion[0];
    homeQposRad[prop.qposIndex + 4] = prop.quaternion[1];
    homeQposRad[prop.qposIndex + 5] = prop.quaternion[2];
    homeQposRad[prop.qposIndex + 6] = prop.quaternion[3];
  }
  const keyframeName = joints.length > 0 || mobile || props.some((prop) => prop.qposIndex !== null) ? "home" : null;

  // Closure and gear constraints compile to MuJoCo equality elements. MuJoCo
  // resolves connect anchor points from the zero-joint reference pose, so
  // closure validation requires both the zero-joint pose and the home pose to
  // satisfy the anchors (keep loop-joint home angles at 0 or use gear coupling).
  const constraints: CompiledRobotConstraint[] = [];
  const equalityLines: string[] = [];
  const contactExcludes: Array<[string, string]> = [];
  const seenExcludes = new Set<string>();
  const addExclude = (bodyA: string, bodyB: string) => {
    const key = bodyA < bodyB ? `${bodyA}|${bodyB}` : `${bodyB}|${bodyA}`;
    if (seenExcludes.has(key)) return;
    seenExcludes.add(key);
    contactExcludes.push([bodyA, bodyB]);
  };
  for (const joint of childrenByParent.get(rootLink.id) ?? []) {
    addExclude(`link_${rootLink.id}`, `link_${joint.childLinkId}`);
  }
  const jointById = new Map(project.joints.map((joint) => [joint.id, joint]));
  const homePoses = computeLinkPoses(project);
  const HINGE_PIN_HALF_LENGTH_M = 0.014;
  for (const constraint of project.constraints ?? []) {
    if (constraint.type === "connect" || constraint.type === "ball" || constraint.type === "hinge") {
      const poseA = homePoses[constraint.linkA];
      if (!poseA) throw new Error(`Constraint "${constraint.id}" references unknown link "${constraint.linkA}".`);
      addExclude(`link_${constraint.linkA}`, `link_${constraint.linkB}`);
      const anchorWorld = poseWorldPoint(poseA, constraint.anchorA);
      if (constraint.type === "hinge") {
        const axis = normalizeAxis(constraint.axis);
        const worldAxis = poseWorldDirection(poseA, axis);
        const names = [`constraint_${constraint.id}_a`, `constraint_${constraint.id}_b`];
        const anchorOffsets = [vecScale(axis, HINGE_PIN_HALF_LENGTH_M), vecScale(axis, -HINGE_PIN_HALF_LENGTH_M)];
        anchorOffsets.forEach((offset, index) => {
          equalityLines.push(
            `<connect name="${names[index]}" body1="link_${constraint.linkA}" body2="link_${constraint.linkB}" anchor="${vecText(vecAdd(constraint.anchorA, offset))}" solref="0.004 1" solimp="0.95 0.99 0.001"/>`,
          );
        });
        constraints.push({
          id: constraint.id,
          type: "hinge",
          linkA: constraint.linkA,
          linkB: constraint.linkB,
          equalityNames: names,
          worldAnchors: [
            vecAdd(anchorWorld, vecScale(worldAxis, HINGE_PIN_HALF_LENGTH_M)),
            vecAdd(anchorWorld, vecScale(worldAxis, -HINGE_PIN_HALF_LENGTH_M)),
          ],
        });
      } else {
        const equalityName = `constraint_${constraint.id}`;
        equalityLines.push(
          `<connect name="${equalityName}" body1="link_${constraint.linkA}" body2="link_${constraint.linkB}" anchor="${vecText(constraint.anchorA)}" solref="0.004 1" solimp="0.95 0.99 0.001"/>`,
        );
        constraints.push({
          id: constraint.id,
          type: constraint.type,
          linkA: constraint.linkA,
          linkB: constraint.linkB,
          equalityNames: [equalityName],
          worldAnchors: [anchorWorld],
        });
      }
    } else if (constraint.type === "gear") {
      const jointA = jointById.get(constraint.jointA);
      const jointB = jointById.get(constraint.jointB);
      if (!jointA || !jointB) throw new Error(`Gear constraint "${constraint.id}" references an unknown joint.`);
      const angular = jointA.type !== "prismatic";
      if (angular !== (jointB.type !== "prismatic")) {
        throw new Error(`Gear constraint "${constraint.id}" must couple two joints of the same kind (both angular or both prismatic).`);
      }
      const offset = constraint.offset ?? 0;
      const constant = angular ? (offset * Math.PI) / 180 : offset;
      const equalityName = `constraint_${constraint.id}`;
      equalityLines.push(
        `<joint name="${equalityName}" joint1="joint_${jointB.id}" joint2="joint_${jointA.id}" polycoef="${formatNumber(constant)} ${formatNumber(constraint.ratio)} 0 0 0" solref="0.004 1" solimp="0.95 0.99 0.001"/>`,
      );
      constraints.push({
        id: constraint.id,
        type: "gear",
        jointA: jointA.id,
        jointB: jointB.id,
        equalityNames: [equalityName],
        worldAnchors: [],
        ratio: constraint.ratio,
        offset,
      });
    }
  }

  const lines: string[] = [
    `<mujoco model="${escapeXmlAttribute(project.name)}">`,
    `  <compiler angle="degree" inertiafromgeom="false"/>`,
    `  <option timestep="${formatNumber(timeStepSeconds)}" gravity="0 0 ${formatNumber(gravity)}" integrator="implicitfast"/>`,
  ];
  if (assetLines.length > 0) {
    lines.push(`  <asset>`, ...assetLines, `  </asset>`);
  }
  lines.push(`  <worldbody>`);

  let floorGeomName: string | null = null;
  if (includeFloor) {
    floorGeomName = "floor";
    lines.push(
      `    <geom name="floor" type="plane" size="2 2 0.1" contype="${ROBOTICS_COMPILE_DEFAULTS.floorContype}" conaffinity="${ROBOTICS_COMPILE_DEFAULTS.floorConaffinity}" friction="${formatNumber(ROBOTICS_COMPILE_DEFAULTS.floorFriction)} ${formatNumber(ROBOTICS_COMPILE_DEFAULTS.contactFrictionHz)} ${formatNumber(ROBOTICS_COMPILE_DEFAULTS.contactFrictionRoll)}"/>`,
    );
  }
  lines.push(...worldLines);
  lines.push(`  </worldbody>`);

  // Base-to-bearing exclusions (first moving link on the fixed base) and
  // closure-link exclusions so constrained links do not collide at pins.
  if (contactExcludes.length > 0) {
    lines.push(`  <contact>`);
    for (const [bodyA, bodyB] of contactExcludes) {
      lines.push(`    <exclude body1="${bodyA}" body2="${bodyB}"/>`);
    }
    lines.push(`  </contact>`);
  }
  if (equalityLines.length > 0) {
    lines.push(`  <equality>`, ...equalityLines.map((line) => `    ${line}`), `  </equality>`);
  }

  if (motorLines.length > 0) {
    lines.push(`  <actuator>`, ...motorLines.map((line) => `    ${line}`), `  </actuator>`);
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
    grippers,
    props,
    constraints,
    keyframeName,
    homeQposRad,
    totalMassKg,
    physical,
  };

  return { xml: `${lines.join("\n")}\n`, metadata };
}
