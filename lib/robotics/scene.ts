import { MATERIALS, type MaterialId } from "./materials.ts";
import { mat3FromEulerDeg, quatFromMat3, vecScale, type Quat } from "./math.ts";
import { PROP_DEFAULTS, ROBOTICS_SCHEMA_VERSION, safeParseRoboticsProject, type RoboticsProject, type RobotProp, type RobotPropShape, type Vec3 } from "./schema.ts";
import { compileRobotToMjcf, ROBOTICS_COMPILE_DEFAULTS, type CompiledRobot } from "./compiler.ts";
import { resolveRobotJointDrives, type RobotJointDriveCommand, type RobotJointDriveResolution, type RobotGripperDriveCommand } from "./bindings.ts";
import type { EffectiveServoSpec } from "./servos.ts";
import type { CircuitProject } from "../circuit/types.ts";
import type { SimulatorSnapshot } from "../simulator/types.ts";

export const SCENE_SCHEMA_VERSION = 1 as const;
export const SCENE_MAX_ROBOTS = 4;

export interface SceneRobot {
  id: string;
  name?: string;
  robot: RoboticsProject;
  position: Vec3;
  rotationDeg?: Vec3;
}

export interface RoboticsScene {
  schemaVersion: typeof SCENE_SCHEMA_VERSION;
  name: string;
  robots: SceneRobot[];
  props?: RobotProp[];
}

export interface SceneValidationIssue { path: string; message: string }
export type SceneParseResult = { success: true; data: RoboticsScene } | { success: false; issues: SceneValidationIssue[] };

const SLUG = /^[a-z][a-z0-9_]*$/;
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const finiteVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));

/** Validate a multi-robot scene with per-robot isolated errors (one bad robot does not hide others). */
export function safeParseRoboticsScene(value: unknown): SceneParseResult {
  const issues: SceneValidationIssue[] = [];
  if (!isRec(value)) return { success: false, issues: [{ path: "$", message: "Expected a scene object." }] };
  for (const key of Object.keys(value)) {
    if (!["schemaVersion", "name", "robots", "props"].includes(key)) issues.push({ path: `$.${key}`, message: `Unknown field "${key}".` });
  }
  if (value.schemaVersion !== SCENE_SCHEMA_VERSION) issues.push({ path: "$.schemaVersion", message: "Expected scene schema version 1." });
  if (typeof value.name !== "string" || !value.name.trim()) issues.push({ path: "$.name", message: "Scene name is required." });
  const robotIds = new Set<string>();
  if (!Array.isArray(value.robots) || value.robots.length < 1 || value.robots.length > SCENE_MAX_ROBOTS) {
    issues.push({ path: "$.robots", message: `A scene needs 1..${SCENE_MAX_ROBOTS} robots.` });
  } else {
    value.robots.forEach((raw, index) => {
      const path = `$.robots[${index}]`;
      if (!isRec(raw)) { issues.push({ path, message: "Expected a robot entry." }); return; }
      for (const key of Object.keys(raw)) {
        if (!["id", "name", "robot", "position", "rotationDeg"].includes(key)) issues.push({ path: `${path}.${key}`, message: `Unknown field "${key}".` });
      }
      if (typeof raw.id !== "string" || !SLUG.test(raw.id)) issues.push({ path: `${path}.id`, message: "Robot id must be a lowercase slug." });
      else if (robotIds.has(raw.id)) issues.push({ path: `${path}.id`, message: `Duplicate robot id "${raw.id}".` });
      else robotIds.add(raw.id);
      if (!finiteVec3(raw.position)) issues.push({ path: `${path}.position`, message: "Robot position must be [x,y,z]." });
      if (raw.rotationDeg !== undefined && !finiteVec3(raw.rotationDeg)) issues.push({ path: `${path}.rotationDeg`, message: "rotationDeg must be [x,y,z]." });
      const parsed = safeParseRoboticsProject(raw.robot);
      if (!parsed.success) {
        for (const issue of parsed.issues.slice(0, 10)) issues.push({ path: `${path}.robot${issue.path.slice(1)}`, message: issue.message });
      }
    });
  }
  if (value.props !== undefined) {
    const synthetic = {
      schemaVersion: ROBOTICS_SCHEMA_VERSION,
      name: "scene props",
      links: [{ id: "ref", name: "ref", parts: [{ kind: "plate", size: [0.1, 0.1, 0.01], origin: [0, 0, 0.005] }] }],
      joints: [],
      props: value.props,
    };
    const parsedProps = safeParseRoboticsProject(synthetic);
    if (!parsedProps.success) {
      for (const issue of parsedProps.issues) issues.push({ path: issue.path.replace(/^\$\.props/, "$.props"), message: issue.message });
    }
  }
  if (issues.length > 0) return { success: false, issues };
  return { success: true, data: value as unknown as RoboticsScene };
}

export interface CompiledSceneJoint {
  key: string;
  robotId: string;
  jointId: string;
  displayName: string;
  jointName: string;
  actuator: { actuatorIndex: number; servo: EffectiveServoSpec; direction: 1 | -1; offsetDeg: number; metersPerDeg: number; offsetMeters: number } | null;
  jointType: "revolute" | "continuous" | "prismatic";
  qposIndex: number;
  dofIndex: number;
  limitsDeg: { minDeg: number; maxDeg: number } | null;
  limitsMeters: { minMeters: number; maxMeters: number } | null;
  homeValue: number;
}

export interface CompiledSceneBody { key: string; robotId: string; linkId: string; bodyName: string }
export interface CompiledSceneGripper {
  key: string;
  robotId: string;
  baseKey: string;
  jawQpos: [number, number];
  jawDof: [number, number];
  actuatorIndices: [number, number];
  travelMeters: number;
  jawForceLimitN: number;
  noLoadSpeedMPerSec: number;
}
export interface CompiledSceneProp {
  prop: RobotProp;
  bodyName: string;
  geomName: string;
  fixed: boolean;
  qposIndex: number | null;
  massKg: number;
  friction: number;
  material: MaterialId;
  shape: RobotPropShape;
  size?: Vec3;
  radius?: number;
  height?: number;
}

export interface CompiledScene {
  xml: string;
  name: string;
  timeStepSeconds: number;
  robots: Array<{ id: string; robot: RoboticsProject; position: Vec3; rotationDeg: Vec3 }>;
  bodies: CompiledSceneBody[];
  joints: CompiledSceneJoint[];
  grippers: CompiledSceneGripper[];
  props: CompiledSceneProp[];
  homeQpos: number[];
}

function extractInner(xml: string, open: string, close: string): string {
  const start = xml.indexOf(open);
  const end = xml.lastIndexOf(close);
  if (start < 0 || end <= start) return "";
  return xml.slice(start + open.length, end).trim();
}

function prefixSnippet(snippet: string, prefix: string): string {
  return snippet
    .replace(/\bname="([^"]+)"/g, (_, name: string) => `name="${prefix}${name}"`)
    .replace(/\b(body1|body2|joint1|joint2|joint|mesh)="([^"]+)"/g, (_, attr: string, ref: string) => `${attr}="${prefix}${ref}"`);
}

function propVolumeAndInertia(prop: RobotProp): { volume: number; unit: Vec3 } {
  if (prop.shape === "box") {
    const [sx, sy, sz] = prop.size!;
    return {
      volume: sx * sy * sz,
      unit: [(sy * sy + sz * sz) / 12, (sx * sx + sz * sz) / 12, (sx * sx + sy * sy) / 12],
    };
  }
  if (prop.shape === "cylinder") {
    const r = prop.radius!;
    const h = prop.height!;
    return { volume: Math.PI * r * r * h, unit: [(3 * r * r + h * h) / 12, (3 * r * r + h * h) / 12, (r * r) / 2] };
  }
  const r = prop.radius!;
  return { volume: (4 / 3) * Math.PI * r * r * r, unit: [(2 / 5) * r * r, (2 / 5) * r * r, (2 / 5) * r * r] };
}

/** Compile a validated multi-robot scene into one simulation model with prefixed names and cross-robot contacts. */
export function compileSceneToMjcf(scene: RoboticsScene, options: { timeStepSeconds?: number; gravity?: number } = {}): CompiledScene {
  const parsed = safeParseRoboticsScene(scene);
  if (!parsed.success) throw new Error(`Invalid robotics scene: ${parsed.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")}`);
  const data = parsed.data;
  const timeStepSeconds = options.timeStepSeconds ?? ROBOTICS_COMPILE_DEFAULTS.timeStepSeconds;
  const gravity = options.gravity ?? ROBOTICS_COMPILE_DEFAULTS.gravity;
  const robotBits = [2, 4, 8, 16];
  const robotCount = data.robots.length;
  const allRobotBits = robotBits.slice(0, robotCount).reduce((a, b) => a | b, 0);
  const floorConaffinity = allRobotBits | 32;

  const robotWorld: string[] = [];
  const assetLines: string[] = [];
  const contactLines: string[] = [];
  const equalityLines: string[] = [];
  const actuatorLines: string[] = [];
  const propLines: string[] = [];
  const bodies: CompiledSceneBody[] = [];
  const joints: CompiledSceneJoint[] = [];
  const grippers: CompiledSceneGripper[] = [];
  const props: CompiledSceneProp[] = [];
  const homeQpos: number[] = [];
  const compiledRobots: Array<{ id: string; robot: RoboticsProject; position: Vec3; rotationDeg: Vec3 }> = [];
  let qposCursor = 0;
  let dofCursor = 0;
  let actuatorCursor = 0;

  data.robots.forEach((entry, robotIndex) => {
    const prefix = `${entry.id}__`;
    const compiled: CompiledRobot = compileRobotToMjcf(entry.robot, { includeFloor: false });
    const metadata = compiled.metadata;
    const rotationDeg: Vec3 = entry.rotationDeg ? [...entry.rotationDeg] as Vec3 : [0, 0, 0];
    const quat = quatFromMat3(mat3FromEulerDeg(rotationDeg));
    const bit = robotBits[robotIndex]!;
    const affinity = 1 | 32 | (allRobotBits & ~bit);
    const rootBodyName = metadata.bodies[0]!.bodyName;
    const rootIsMobile = entry.robot.mobile === true;
    let world = extractInner(compiled.xml, "<worldbody>", "</worldbody>");
    const rootLine = `<body name="${rootBodyName}" pos="0 0 0">`;
    if (!world.includes(rootLine)) throw new Error(`Scene robot "${entry.id}" has an unexpected root body layout.`);
    if (!rootIsMobile) {
      world = world.replace(rootLine, `<body name="${rootBodyName}" pos="${entry.position.map((v) => Number(v.toFixed(9))).join(" ")}" quat="${quat.map((v) => Number(v.toFixed(9))).join(" ")}">`);
    }
    world = prefixSnippet(world, prefix).replace(/contype="\d+" conaffinity="\d+"/g, `contype="${bit}" conaffinity="${affinity}"`);
    robotWorld.push(world.split("\n").map((line) => `    ${line}`).join("\n"));

    const asset = extractInner(compiled.xml, "<asset>", "</asset>");
    if (asset) assetLines.push(prefixSnippet(asset, prefix));
    const contact = extractInner(compiled.xml, "<contact>", "</contact>");
    if (contact) contactLines.push(prefixSnippet(contact, prefix));
    const equality = extractInner(compiled.xml, "<equality>", "</equality>");
    if (equality) equalityLines.push(prefixSnippet(equality, prefix));
    const actuator = extractInner(compiled.xml, "<actuator>", "</actuator>");
    if (actuator) actuatorLines.push(prefixSnippet(actuator, prefix));

    const keyframeMatch = compiled.xml.match(/<key name="[^"]+" qpos="([^"]*)"\/>/);
    const qposValues = keyframeMatch ? keyframeMatch[1]!.trim().split(/\s+/).filter(Boolean).map(Number) : [];
    if (rootIsMobile) {
      if (qposValues.length < 7) throw new Error(`Scene robot "${entry.id}" is mobile but has no free-root keyframe.`);
      qposValues[0] = entry.position[0];
      qposValues[1] = entry.position[1];
      qposValues[2] = entry.position[2];
      qposValues[3] = quat[0];
      qposValues[4] = quat[1];
      qposValues[5] = quat[2];
      qposValues[6] = quat[3];
    }
    const robotQposOffset = qposCursor;
    const robotDofOffset = dofCursor;
    const robotActuatorOffset = actuatorCursor;
    for (const value of qposValues) homeQpos.push(value);
    qposCursor += qposValues.length;
    // A free root consumes 7 qpos coordinates but 6 DOFs; every other qpos coordinate has one DOF.
    dofCursor += qposValues.length - (rootIsMobile ? 1 : 0);
    actuatorCursor += metadata.joints.filter((joint) => joint.actuator).length;

    for (const body of metadata.bodies) {
      bodies.push({ key: `${entry.id}:${body.linkId}`, robotId: entry.id, linkId: body.linkId, bodyName: `${prefix}${body.bodyName}` });
    }
    for (const joint of metadata.joints) {
      joints.push({
        key: `${entry.id}:${joint.jointId}`,
        robotId: entry.id,
        jointId: joint.jointId,
        displayName: `${entry.name ?? entry.id}: ${joint.displayName}`,
        jointName: `${prefix}${joint.jointName}`,
        actuator: joint.actuator
          ? {
            actuatorIndex: robotActuatorOffset + joint.actuator.actuatorIndex,
            servo: joint.actuator.servo,
            direction: joint.actuator.direction,
            offsetDeg: joint.actuator.offsetDeg,
            metersPerDeg: joint.actuator.metersPerDeg,
            offsetMeters: joint.actuator.offsetMeters,
          }
          : null,
        jointType: joint.jointType,
        qposIndex: robotQposOffset + joint.qposIndex,
        dofIndex: robotDofOffset + joint.dofIndex,
        limitsDeg: joint.jointType === "continuous" ? null : joint.limitsDeg,
        limitsMeters: joint.limitsMeters,
        homeValue: joint.homeValue,
      });
    }
    for (const gripper of metadata.grippers) {
      grippers.push({
        key: `${entry.id}:${gripper.key}`,
        robotId: entry.id,
        baseKey: gripper.key,
        jawQpos: [robotQposOffset + gripper.qposIndices[0], robotQposOffset + gripper.qposIndices[1]],
        jawDof: [robotDofOffset + gripper.dofIndices[0], robotDofOffset + gripper.dofIndices[1]],
        actuatorIndices: [robotActuatorOffset + gripper.actuatorIndices[0], robotActuatorOffset + gripper.actuatorIndices[1]],
        travelMeters: gripper.travelMeters,
        jawForceLimitN: gripper.jawForceLimitN,
        noLoadSpeedMPerSec: gripper.noLoadSpeedMPerSec,
      });
    }
    compiledRobots.push({ id: entry.id, robot: entry.robot, position: [...entry.position] as Vec3, rotationDeg });
  });

  for (const prop of data.props ?? []) {
    const rotationDeg: Vec3 = prop.rotationDeg ? [...prop.rotationDeg] as Vec3 : [0, 0, 0];
    const quaternion: Quat = quatFromMat3(mat3FromEulerDeg(rotationDeg));
    const material: MaterialId = prop.material ?? PROP_DEFAULTS.material;
    const friction = prop.friction ?? PROP_DEFAULTS.friction;
    const { volume, unit } = propVolumeAndInertia(prop);
    const massKg = prop.massKg ?? volume * MATERIALS[material].densityKgM3;
    const fixed = prop.fixed === true;
    const bodyName = `scene_prop_${prop.id}`;
    const geomName = `scene_geom_prop_${prop.id}`;
    let typeAttr: string;
    let sizeAttr: string;
    if (prop.shape === "box") { typeAttr = "box"; sizeAttr = prop.size!.map((v) => (v / 2).toFixed(9)).join(" "); }
    else if (prop.shape === "cylinder") { typeAttr = "cylinder"; sizeAttr = `${prop.radius} ${(prop.height! / 2).toFixed(9)}`; }
    else { typeAttr = "sphere"; sizeAttr = String(prop.radius); }
    const qposIndex = fixed ? null : qposCursor;
    if (qposIndex !== null) {
      const base = qposCursor;
      qposCursor += 7;
      dofCursor += 6;
      homeQpos.push(prop.position[0], prop.position[1], prop.position[2], quaternion[0], quaternion[1], quaternion[2], quaternion[3]);
      void base;
    }
    propLines.push(
      `    <body name="${bodyName}" pos="${prop.position.join(" ")}" quat="${quaternion.map((v) => Number(v.toFixed(9))).join(" ")}">`,
      ...(fixed ? [] : [`      <freejoint name="free_${bodyName}"/>`]),
      `      <inertial pos="0 0 0" mass="${massKg.toFixed(9)}" diaginertia="${vecScale(unit, massKg).map((v) => v.toFixed(12)).join(" ")}"/>`,
      `      <geom name="${geomName}" type="${typeAttr}" pos="0 0 0" size="${sizeAttr}" contype="32" conaffinity="63" friction="${friction} 0.005 0.0001"/>`,
      `    </body>`,
    );
    props.push({ prop, bodyName, geomName, fixed, qposIndex, massKg, friction, material, shape: prop.shape, size: prop.size, radius: prop.radius, height: prop.height });
  }

  const lines: string[] = [
    `<mujoco model="${data.name.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;")}">`,
    `  <compiler angle="degree" inertiafromgeom="false"/>`,
    `  <option timestep="${timeStepSeconds}" gravity="0 0 ${gravity}" integrator="implicitfast"/>`,
    ...(assetLines.length > 0 ? [`  <asset>`, ...assetLines.flatMap((line) => line.split("\n").map((l) => `    ${l}`)), `  </asset>`] : []),
    `  <worldbody>`,
    `    <geom name="floor" type="plane" size="3 3 0.1" contype="1" conaffinity="${floorConaffinity}" friction="0.8 0.005 0.0001"/>`,
    ...robotWorld,
    ...propLines,
    `  </worldbody>`,
  ];
  if (contactLines.length > 0) lines.push(`  <contact>`, ...contactLines.map((s) => s.split("\n").map((l) => `    ${l}`).join("\n")), `  </contact>`);
  if (equalityLines.length > 0) lines.push(`  <equality>`, ...equalityLines.map((s) => s.split("\n").map((l) => `    ${l}`).join("\n")), `  </equality>`);
  if (actuatorLines.length > 0) lines.push(`  <actuator>`, ...actuatorLines.map((s) => s.split("\n").map((l) => `    ${l}`).join("\n")), `  </actuator>`);
  lines.push(`  <keyframe>`, `    <key name="home" qpos="${homeQpos.map((v) => Number(v.toFixed(12))).join(" ")}"/>`, `  </keyframe>`, `</mujoco>`);
  return {
    xml: `${lines.join("\n")}\n`,
    name: data.name,
    timeStepSeconds,
    robots: compiledRobots,
    bodies,
    joints,
    grippers,
    props,
    homeQpos,
  };
}

export interface SceneDriveResolution {
  /** Joint drives keyed `robotId:jointId`. */
  drives: Record<string, RobotJointDriveCommand>;
  /** Gripper drives keyed `robotId:gripperKey`. */
  gripperDrives: Record<string, RobotGripperDriveCommand>;
  /** Per-robot binding resolutions, isolated so one robot's failure does not break another. */
  robots: Record<string, RobotJointDriveResolution>;
  activeByRobot: Record<string, number>;
}

/** Resolve circuit bindings for every robot independently and prefix keys with `robotId:`. */
export function resolveSceneJointDrives(
  scene: RoboticsScene,
  project: CircuitProject | null | undefined,
  snapshot: SimulatorSnapshot | null | undefined,
): SceneDriveResolution {
  const result: SceneDriveResolution = { drives: {}, gripperDrives: {}, robots: {}, activeByRobot: {} };
  for (const entry of scene.robots) {
    const resolved = resolveRobotJointDrives(entry.robot, project, snapshot);
    result.robots[entry.id] = resolved;
    result.activeByRobot[entry.id] = resolved.activeCount;
    for (const [jointId, drive] of Object.entries(resolved.drives)) result.drives[`${entry.id}:${jointId}`] = drive;
    for (const [gripperKey, drive] of Object.entries(resolved.gripperDrives)) result.gripperDrives[`${entry.id}:${gripperKey}`] = drive;
  }
  return result;
}

/** Migrate a legacy single-robot project into a one-robot scene. */
export function sceneFromRobot(robot: RoboticsProject, id = "robot1"): RoboticsScene {
  return {
    schemaVersion: SCENE_SCHEMA_VERSION,
    name: `${robot.name} scene`,
    robots: [{ id, name: robot.name, robot: structuredClone(robot), position: [0, 0, 0] }],
    ...(robot.props ? { props: structuredClone(robot.props) } : {}),
  };
}
