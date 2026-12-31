import type { MjData, MjModel } from "@mujoco/mujoco";

import { compileRobotToMjcf } from "../compiler.ts";
import { linkAabb, type Aabb } from "../parts.ts";
import {
  ROBOT_PART_KINDS,
  safeParseRoboticsProject,
  type RoboticsProject,
  type Vec3,
} from "../schema.ts";
import { servoControlTorque } from "../servo-controller.ts";
import type { CircuitProject } from "../../circuit/types.ts";
import {
  gripperRequirementForPrompt,
  listCircuitServoComponents,
} from "./decision.ts";

export interface RobotPhysicsProbeResult {
  ok: boolean;
  issues: string[];
  steps: number;
}

export type RobotProbe = (robot: RoboticsProject) => Promise<RobotPhysicsProbeResult>;

interface ProbeRuntime {
  MjModel: { from_xml_string(xml: string): MjModel };
  MjData: new (model: MjModel) => MjData;
  mj_step(model: MjModel, data: MjData): void;
  mj_forward(model: MjModel, data: MjData): void;
  mj_resetDataKeyframe(model: MjModel, data: MjData, keyframe: number): void;
}

let mujocoRuntimePromise: Promise<ProbeRuntime> | null = null;

async function loadMujocoRuntime(): Promise<ProbeRuntime> {
  if (!mujocoRuntimePromise) {
    mujocoRuntimePromise = import("@mujoco/mujoco").then(async (module) => {
      const load = (module as unknown as { default: () => Promise<unknown> }).default;
      return await load() as ProbeRuntime;
    });
  }
  return mujocoRuntimePromise;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function allFinite(values: ArrayLike<number>): boolean {
  for (let index = 0; index < values.length; index += 1) {
    if (!Number.isFinite(values[index])) return false;
  }
  return true;
}

/**
 * Short headless MuJoCo probe for generated robots: compile MJCF, hold the
 * home pose with rated servo torque, then let the robot go limp for a short
 * collision/limit stability check. Returns deterministic issues on failure.
 */
export async function probeRobotPhysics(robot: RoboticsProject): Promise<RobotPhysicsProbeResult> {
  let compiled;
  try {
    compiled = compileRobotToMjcf(robot);
  } catch (error) {
    return { ok: false, issues: [`MJCF compilation failed: ${errorMessage(error)}`], steps: 0 };
  }
  let runtime: ProbeRuntime;
  try {
    runtime = await loadMujocoRuntime();
  } catch (error) {
    return { ok: false, issues: [`MuJoCo runtime could not load: ${errorMessage(error)}`], steps: 0 };
  }

  let model: MjModel | null = null;
  let data: MjData | null = null;
  let steps = 0;
  try {
    model = runtime.MjModel.from_xml_string(compiled.xml);
    data = new runtime.MjData(model);
    const metadata = compiled.metadata;
    const issues: string[] = [];

    const checkFinite = (phase: string) => {
      if (!allFinite(data!.qpos) || !allFinite(data!.qvel) || !allFinite(data!.xpos) || !allFinite(data!.xquat) || !allFinite(data!.ctrl)) {
        issues.push(`Headless MuJoCo probe produced non-finite state during ${phase}.`);
      }
    };
    const checkLimits = (phase: string, toleranceRad: number) => {
      for (const joint of metadata.joints) {
        const angleRad = data!.qpos[joint.qposIndex];
        const minRad = (joint.limitsDeg.minDeg * Math.PI) / 180;
        const maxRad = (joint.limitsDeg.maxDeg * Math.PI) / 180;
        if (angleRad < minRad - toleranceRad || angleRad > maxRad + toleranceRad) {
          issues.push(`Headless MuJoCo probe exceeded ${joint.jointId} limits during ${phase} (${(angleRad * 180 / Math.PI).toFixed(1)}° outside [${joint.limitsDeg.minDeg}, ${joint.limitsDeg.maxDeg}]).`);
        }
      }
    };

    // 1) Powered hold at home with the rated servo controller.
    runtime.mj_resetDataKeyframe(model, data, 0);
    runtime.mj_forward(model, data);
    const holdSteps = 250;
    for (let step = 0; step < holdSteps; step += 1) {
      for (const joint of metadata.joints) {
        const actuator = joint.actuator;
        if (!actuator) continue;
        data.ctrl[actuator.actuatorIndex] = servoControlTorque({
          currentAngleRad: data.qpos[joint.qposIndex],
          angularVelocityRadPerSec: data.qvel[joint.dofIndex],
          targetDeg: joint.homeDeg,
          maxTorqueNm: actuator.servo.maxTorqueNm,
          noLoadSpeedDegPerSec: actuator.servo.noLoadSpeedDegPerSec,
          enabled: true,
        });
      }
      runtime.mj_step(model, data);
      steps += 1;
      if (step % 50 === 49) {
        checkFinite("powered hold");
        if (issues.length) break;
      }
    }
    if (!issues.length) checkLimits("powered hold", 0.08);

    // 2) Limp fall / collision stability.
    if (!issues.length) {
      runtime.mj_resetDataKeyframe(model, data, 0);
      runtime.mj_forward(model, data);
      data.ctrl.fill(0);
      const limpSteps = 150;
      for (let step = 0; step < limpSteps; step += 1) {
        runtime.mj_step(model, data);
        steps += 1;
      }
      checkFinite("limp fall");
      if (!issues.length) {
        checkLimits("limp fall", 0.12);
        for (const joint of metadata.joints) {
          const velocity = data.qvel[joint.dofIndex];
          if (Math.abs(velocity) > 200) {
            issues.push(`Headless MuJoCo probe became unstable: joint ${joint.jointId} velocity ${velocity.toFixed(1)} rad/s.`);
            break;
          }
        }
      }
    }
    return { ok: issues.length === 0, issues: [...new Set(issues)].slice(0, 8), steps };
  } catch (error) {
    return { ok: false, issues: [`Headless MuJoCo probe failed: ${errorMessage(error)}`], steps };
  } finally {
    try {
      data?.delete();
    } finally {
      model?.delete();
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const MECHANICAL_KINDS = new Set<string>(ROBOT_PART_KINDS);
const ELECTRONIC_KIND_HINT = /(?:servo|motor|pcb|board|led|light|wire|cable|circuit|electronic|sensor|camera|lens|battery|module|display|resistor|capacitor|transistor|chip|switch|button)/i;

function electronicPartIssues(rawRobot: unknown): string[] {
  const issues: string[] = [];
  if (!isRecord(rawRobot)) return issues;
  if (Array.isArray(rawRobot.links)) {
    rawRobot.links.forEach((link, linkIndex) => {
      if (!isRecord(link) || !Array.isArray(link.parts)) return;
      link.parts.forEach((part, partIndex) => {
        if (!isRecord(part) || typeof part.kind !== "string" || MECHANICAL_KINDS.has(part.kind)) return;
        if (ELECTRONIC_KIND_HINT.test(part.kind)) {
          issues.push(
            `$.links[${linkIndex}].parts[${partIndex}].kind "${part.kind}" is electronic: 3D robot parts must be mechanical only (${ROBOT_PART_KINDS.join(", ")}). Servos, PCBs, LEDs, wiring, and electronics belong to the circuit; bind servos only through joint actuators.`,
          );
        }
      });
    });
  }
  for (const field of ["electronics", "servos", "wiring", "pcbs", "sensors", "motors", "leds"]) {
    if (field in rawRobot) {
      issues.push(`$.${field} is not allowed: the 3D robot is purely mechanical and only references circuit servos through joint actuator bindings.`);
    }
  }
  return issues;
}

function bindingIssues(robot: RoboticsProject, circuitProject: CircuitProject): string[] {
  const issues: string[] = [];
  const servos = listCircuitServoComponents(circuitProject);
  if (servos.length === 0) return ["The circuit has no servo components to bind to robot joints."];
  const byId = new Map(servos.map((servo) => [servo.componentId, servo]));
  if (robot.joints.length !== servos.length) {
    issues.push(`Robot must have exactly ${servos.length} joint${servos.length === 1 ? "" : "s"}, one for each supplied servo component, but it has ${robot.joints.length}.`);
  }
  const used = new Map<string, string>();
  robot.joints.forEach((joint, index) => {
    const actuator = joint.actuator;
    if (!actuator) {
      issues.push(`$.joints[${index}].actuator is required: every robot joint must bind a distinct circuit servo component.`);
      return;
    }
    const servo = byId.get(actuator.componentId);
    if (!servo) {
      issues.push(`$.joints[${index}].actuator.componentId "${actuator.componentId}" is not a supplied circuit servo component. Use exactly one of: ${servos.map((item) => `${item.componentId} (${item.type})`).join(", ")}.`);
      return;
    }
    const existing = used.get(actuator.componentId);
    if (existing) {
      issues.push(`$.joints[${index}].actuator.componentId "${actuator.componentId}" is already bound to joint "${existing}"; each servo component may bind only one joint.`);
    } else {
      used.set(actuator.componentId, joint.id);
    }
    const expectedModel = servo.servoModel;
    if ((actuator.servoModel ?? "generic") !== expectedModel) {
      issues.push(`$.joints[${index}].actuator.servoModel must be "${expectedModel}" to match circuit servo component "${servo.componentId}" (${servo.type}).`);
    }
    const expectedOffset = joint.homeDeg - actuator.direction * 90;
    if (Math.abs(actuator.offsetDeg - expectedOffset) > 1e-6) {
      issues.push(`$.joints[${index}].actuator.offsetDeg is ${actuator.offsetDeg} but must be ${expectedOffset} (= homeDeg - direction * 90) so a centered 90° servo command holds the home pose.`);
    }
  });
  for (const servo of servos) {
    if (!used.has(servo.componentId)) {
      issues.push(`Servo component "${servo.componentId}" (${servo.label}) is not bound to any robot joint; every supplied servo component must be bound exactly once.`);
    }
  }
  return issues;
}

function gripperIssues(robot: RoboticsProject, prompt: string): string[] {
  const issues: string[] = [];
  const requirement = gripperRequirementForPrompt(prompt);
  const gripperLinks: string[] = [];
  let gripperCount = 0;
  for (const link of robot.links) {
    const count = link.parts.filter((part) => part.kind === "gripper").length;
    gripperCount += count;
    if (count > 0) gripperLinks.push(link.id);
  }
  if (requirement === "required" && gripperCount === 0) {
    issues.push("Arm-like robot must include exactly one gripper part (kind \"gripper\") on its end link because the request does not explicitly exclude a gripper.");
  }
  if (requirement === "forbidden" && gripperCount > 0) {
    issues.push("The request explicitly excludes a gripper, so the robot must not include any gripper part.");
  }
  if (gripperCount > 1) {
    issues.push("A robot may include at most one gripper part; mount a single gripper on the end link.");
  }
  if (gripperCount === 1) {
    const parentLinks = new Set(robot.joints.map((joint) => joint.parentLinkId));
    if (parentLinks.has(gripperLinks[0]!)) {
      issues.push(`Gripper part is on link "${gripperLinks[0]}", which is not an end link (it has a child joint). Mount the gripper on a leaf/end link.`);
    }
  }
  return issues;
}

function distanceToAabb(point: Vec3, box: Aabb): number {
  let squared = 0;
  for (let axis = 0; axis < 3; axis += 1) {
    const coordinate = point[axis];
    const delta = coordinate < box.min[axis]
      ? box.min[axis] - coordinate
      : coordinate > box.max[axis]
        ? coordinate - box.max[axis]
        : 0;
    squared += delta * delta;
  }
  return Math.sqrt(squared);
}

function geometryIssues(robot: RoboticsProject): string[] {
  const issues: string[] = [];
  const linksById = new Map(robot.links.map((link) => [link.id, link]));
  robot.joints.forEach((joint, index) => {
    const parent = linksById.get(joint.parentLinkId);
    const child = linksById.get(joint.childLinkId);
    if (!parent || !child) return;
    try {
      const parentDistance = distanceToAabb(joint.origin, linkAabb(parent));
      if (parentDistance > 0.03) {
        issues.push(`$.joints[${index}].origin [${joint.origin.join(", ")}] is ${parentDistance.toFixed(3)} m from the geometry of parent link "${parent.id}"; place the joint anchor on the parent link (within 0.03 m of its parts).`);
      }
      const childDistance = distanceToAabb([0, 0, 0], linkAabb(child));
      if (childDistance > 0.035) {
        issues.push(`$.joints[${index}] child link "${child.id}" geometry is ${childDistance.toFixed(3)} m from its local frame origin; child link parts must start at or touch (0,0,0) so the joint connects to the link.`);
      }
    } catch {
      issues.push(`$.joints[${index}] geometry bounds could not be computed for parent "${parent.id}" / child "${child.id}".`);
    }
  });
  return issues;
}

export interface RobotValidationOptions {
  circuitProject: CircuitProject;
  prompt: string;
  /** Injectable probe for tests; defaults to the headless MuJoCo probe. */
  probe?: RobotProbe;
  skipPhysicsProbe?: boolean;
}

export type RobotValidationResult =
  | { ok: true; robot: RoboticsProject; issues: []; warnings: string[] }
  | { ok: false; robot?: undefined; issues: string[]; warnings?: string[] };

/**
 * Deterministic validation for an AI-generated robot: mechanical-only schema,
 * servo binding completeness, gripper rule, joint-vs-geometry checks, MJCF
 * compilation, and a short headless MuJoCo stability probe.
 */
export async function validateGeneratedRobot(
  rawRobot: unknown,
  options: RobotValidationOptions,
): Promise<RobotValidationResult> {
  const issues: string[] = [];
  issues.push(...electronicPartIssues(rawRobot));

  const parsed = safeParseRoboticsProject(rawRobot);
  if (!parsed.success) {
    for (const issue of parsed.issues.slice(0, 24)) {
      issues.push(`${issue.path}: ${issue.message}`);
    }
    return { ok: false, issues: [...new Set(issues)].slice(0, 30) };
  }
  const robot = parsed.data;

  issues.push(...bindingIssues(robot, options.circuitProject));
  issues.push(...gripperIssues(robot, options.prompt));
  issues.push(...geometryIssues(robot));
  if (issues.length) return { ok: false, issues: [...new Set(issues)].slice(0, 30) };

  if (!options.skipPhysicsProbe) {
    const probe = options.probe ?? probeRobotPhysics;
    let result: RobotPhysicsProbeResult;
    try {
      result = await probe(robot);
    } catch (error) {
      result = { ok: false, issues: [`Headless MuJoCo probe threw: ${errorMessage(error)}`], steps: 0 };
    }
    if (!result.ok) {
      return { ok: false, issues: [...new Set(result.issues)].slice(0, 12) };
    }
  }

  return { ok: true, robot: structuredClone(robot), issues: [], warnings: [] };
}
