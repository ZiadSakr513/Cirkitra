import type { MjData, MjModel } from "@mujoco/mujoco";

import { isServoComponentType, isStepperComponentType } from "../bindings.ts";
import { compileRobotToMjcf } from "../compiler.ts";
import { mat3FromEulerDeg, mat3Transpose, mat3Vec, vecSub } from "../math.ts";
import { computeLinkPoses, poseWorldPoint } from "../kinematics.ts";
import { computeLinkPhysical, linkAabb, partAabb, type Aabb } from "../parts.ts";
import {
  ROBOT_PART_KINDS,
  jointHomeValue,
  safeParseRoboticsProject,
  type RoboticsProject,
  type Vec3,
} from "../schema.ts";
import { servoControlForce, servoControlTorque } from "../servo-controller.ts";
import { resolveServoSpec } from "../servos.ts";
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
  mj_name2id(model: MjModel, type: number, name: string): number;
  mjtObj: { mjOBJ_BODY: { value: number } };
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
        if (joint.jointType === "continuous") continue;
        if (joint.jointType === "prismatic") {
          const positionMeters = data!.qpos[joint.qposIndex];
          const limits = joint.limitsMeters;
          if (!limits) continue;
          const toleranceMeters = toleranceRad * 0.1;
          if (positionMeters < limits.minMeters - toleranceMeters || positionMeters > limits.maxMeters + toleranceMeters) {
            issues.push(`Headless MuJoCo probe exceeded ${joint.jointId} travel limits during ${phase} (${positionMeters.toFixed(4)} m outside [${limits.minMeters}, ${limits.maxMeters}] m).`);
          }
          continue;
        }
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
    const rootBody = metadata.bodies.find((body) => body.parentLinkId === null) ?? metadata.bodies[0];
    const rootMuJoCoId = rootBody
      ? runtime.mj_name2id(model, runtime.mjtObj.mjOBJ_BODY.value, rootBody.bodyName)
      : -1;
    const rootInitialZ = rootMuJoCoId >= 0 ? data!.xpos[rootMuJoCoId * 3 + 2] : 0;
    const rootInitialQuat = rootMuJoCoId >= 0
      ? [data!.xquat[rootMuJoCoId * 4], data!.xquat[rootMuJoCoId * 4 + 1], data!.xquat[rootMuJoCoId * 4 + 2], data!.xquat[rootMuJoCoId * 4 + 3]] as const
      : [1, 0, 0, 0] as const;
    const holdSteps = 500;
    for (let step = 0; step < holdSteps; step += 1) {
      for (const joint of metadata.joints) {
        const actuator = joint.actuator;
        if (!actuator) continue;
        if (joint.jointType === "prismatic") {
          const noLoadSpeedMPerSec = actuator.servo.noLoadSpeedDegPerSec * actuator.metersPerDeg;
          data.ctrl[actuator.actuatorIndex] = servoControlForce({
            currentMeters: data.qpos[joint.qposIndex],
            velocityMPerSec: data.qvel[joint.dofIndex],
            targetMeters: joint.homeMeters,
            maxForceN: actuator.servo.maxTorqueNm,
            noLoadSpeedMPerSec,
            enabled: true,
          });
        } else {
          data.ctrl[actuator.actuatorIndex] = servoControlTorque({
            currentAngleRad: data.qpos[joint.qposIndex],
            angularVelocityRadPerSec: data.qvel[joint.dofIndex],
            targetDeg: joint.homeDeg,
            maxTorqueNm: actuator.servo.maxTorqueNm,
            noLoadSpeedDegPerSec: actuator.servo.noLoadSpeedDegPerSec,
            enabled: true,
          });
        }
      }
      runtime.mj_step(model, data);
      steps += 1;
      if (step % 50 === 49) {
        checkFinite("powered hold");
        if (issues.length) break;
      }
    }
    if (!issues.length) checkLimits("powered hold", 0.08);

    // Mobile robots must actually support their own weight with the rated
    // servos. A valid home pose, limits, and finite state are not enough: an
    // under-torqued quadruped can pass those checks while slowly collapsing
    // onto its belly. Catch the drop/tilt here so the robot stage repairs the
    // sizing instead of publishing a robot that falls on startup.
    if (!issues.length && robot.mobile === true && rootMuJoCoId >= 0) {
      const rootFinalZ = data!.xpos[rootMuJoCoId * 3 + 2];
      const dropM = rootInitialZ - rootFinalZ;
      const finalQuat = [
        data!.xquat[rootMuJoCoId * 4],
        data!.xquat[rootMuJoCoId * 4 + 1],
        data!.xquat[rootMuJoCoId * 4 + 2],
        data!.xquat[rootMuJoCoId * 4 + 3],
      ] as const;
      const initialTilt = 2 * Math.acos(Math.min(1, Math.abs(rootInitialQuat[0])));
      const finalTilt = 2 * Math.acos(Math.min(1, Math.abs(finalQuat[0])));
      const tiltDelta = Math.abs(finalTilt - initialTilt);
      if (dropM > 0.03) {
        issues.push(
          `Mobile robot did not hold its home pose under rated servo torque: root link "${rootBody?.linkId ?? "root"}" dropped ${dropM.toFixed(3)} m after ${holdSteps} ms (limit 0.030 m). The ${metadata.totalMassKg.toFixed(2)} kg mechanism is too heavy for its servos: reduce chassis plate footprint/thickness and leg link lengths (for SG90 micro servos use the micro-quadruped recipe: 0.14x0.08x0.02 m plastic body, 0.055 m legs, ~0.4 kg total) or use higher-torque servos.`,
        );
      } else if (tiltDelta > 0.2) {
        issues.push(
          `Mobile robot did not hold its home pose under rated servo torque: root link "${rootBody?.linkId ?? "root"}" tilted ${tiltDelta.toFixed(2)} rad after ${holdSteps} ms (limit 0.20 rad). The ${metadata.totalMassKg.toFixed(2)} kg mechanism is too heavy or unbalanced for its servos; reduce part sizes/thicknesses/leg lengths or use higher-torque servos.`,
        );
      }
    }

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

/**
 * Generated robots sometimes bind a stepper or DC motor component through a
 * default (servo) actuator because drive was omitted. Infer the actuator kind
 * from the bound circuit component instead of failing the whole design.
 */
function inferNonServoActuatorDrives(robot: RoboticsProject, circuitProject: CircuitProject, warnings: string[]): void {
  const byId = new Map(circuitProject.components.map((component) => [component.id, component]));
  for (const joint of robot.joints) {
    const actuator = joint.actuator;
    if (!actuator || (actuator.drive ?? "servo") !== "servo") continue;
    const component = byId.get(actuator.componentId);
    if (!component || isServoComponentType(component.type)) continue;
    if (isStepperComponentType(component.type)) {
      actuator.drive = "stepper";
      if (joint.type !== "prismatic" && Math.abs(actuator.offsetDeg - joint.homeDeg) > 1e-6) {
        actuator.offsetDeg = joint.homeDeg;
      }
      warnings.push(`Set joint "${joint.id}" actuator.drive to "stepper" because "${component.id}" is a ${component.type}, not a servo.`);
    } else if (component.type === "dc-motor") {
      actuator.drive = "dcMotor";
      warnings.push(`Set joint "${joint.id}" actuator.drive to "dcMotor" because "${component.id}" is a dc-motor, not a servo.`);
    }
  }
}

/** Links that participate in a point/hinge closure loop (used to allow passive loop joints). */
function loopConstrainedLinkIds(robot: RoboticsProject): Set<string> {
  const links = new Set<string>();
  for (const constraint of robot.constraints ?? []) {
    if (constraint.type === "gear") continue;
    links.add(constraint.linkA);
    links.add(constraint.linkB);
  }
  return links;
}

/** Home-pose consistency for declarative constraints and gear couplings. */
function constraintIssues(robot: RoboticsProject): string[] {
  const issues: string[] = [];
  const constraints = robot.constraints ?? [];
  if (constraints.length === 0) return issues;
  const poses = computeLinkPoses(robot);
  const zeroJointValues: Record<string, number> = Object.fromEntries(robot.joints.map((joint) => [joint.id, 0]));
  const zeroPoses = computeLinkPoses(robot, zeroJointValues);
  const jointById = new Map(robot.joints.map((joint) => [joint.id, joint]));
  const anchorToleranceM = 0.003;
  constraints.forEach((constraint, index) => {
    const path = `$.constraints[${index}]`;
    if (constraint.type === "gear") {
      const jointA = jointById.get(constraint.jointA);
      const jointB = jointById.get(constraint.jointB);
      if (!jointA || !jointB) return;
      const angular = jointA.type !== "prismatic";
      if (angular !== (jointB.type !== "prismatic")) {
        issues.push(`${path} gear constraint "${constraint.id}" couples an angular joint ("${jointA.id}") with a prismatic joint ("${jointB.id}"); both joints must be the same kind (both angular or both prismatic).`);
        return;
      }
      const offset = constraint.offset ?? 0;
      const qA = jointHomeValue(jointA);
      const qB = jointHomeValue(jointB);
      const expectedQB = offset + constraint.ratio * qA;
      const tolerance = angular ? 0.05 : 5e-4;
      if (Math.abs(qB - expectedQB) > tolerance) {
        const suggestedOffset = Number((qB - constraint.ratio * qA).toFixed(angular ? 3 : 6));
        issues.push(`${path} gear constraint "${constraint.id}" is not satisfied at home: it requires q(${jointB.id}) = offset + ratio * q(${jointA.id}) = ${expectedQB.toFixed(angular ? 3 : 6)}${angular ? " deg" : " m"}, but ${jointB.id} home is ${qB}${angular ? " deg" : " m"}. Set offset to ${suggestedOffset} (or adjust home angles).`);
      }
      return;
    }
    const poseA = poses[constraint.linkA];
    const poseB = poses[constraint.linkB];
    if (!poseA || !poseB) return;
    const worldA = poseWorldPoint(poseA, constraint.anchorA);
    const worldB = poseWorldPoint(poseB, constraint.anchorB);
    const gap = Math.hypot(worldA[0] - worldB[0], worldA[1] - worldB[1], worldA[2] - worldB[2]);
    if (gap > anchorToleranceM) {
      const suggestedAnchorB = mat3Vec(mat3Transpose(poseB.rotation), vecSub(worldA, poseB.position));
      issues.push(
        `${path} ${constraint.type} constraint "${constraint.id}" anchors do not meet at the home pose: ${constraint.linkA} anchor is at [${formatSnapVec(worldA)}] but ${constraint.linkB} anchor is at [${formatSnapVec(worldB)}] (gap ${gap.toFixed(4)} m). Place both anchors at the same shared pivot in world space at home. Keeping anchorA=[${formatSnapVec(constraint.anchorA)}], set anchorB=[${formatSnapVec(suggestedAnchorB)}] in ${constraint.linkB} local coordinates (computed from the home pose) so the two anchors coincide, or move both links so their pivot hardware actually meets.`,
      );
      return;
    }
    const zeroA = zeroPoses[constraint.linkA];
    const zeroB = zeroPoses[constraint.linkB];
    if (zeroA && zeroB) {
      const zeroPointA = poseWorldPoint(zeroA, constraint.anchorA);
      const zeroPointB = poseWorldPoint(zeroB, constraint.anchorB);
      const zeroGap = Math.hypot(zeroPointA[0] - zeroPointB[0], zeroPointA[1] - zeroPointB[1], zeroPointA[2] - zeroPointB[2]);
      if (zeroGap > anchorToleranceM) {
        issues.push(
          `${path} ${constraint.type} constraint "${constraint.id}" does not close in the zero-joint reference pose (gap ${zeroGap.toFixed(4)} m between ${constraint.linkA} and ${constraint.linkB} anchors). Set loop joint homeDeg/homeMeters to 0 for joints between "${constraint.linkA}" and "${constraint.linkB}" so the reference pose matches the home pose, or replace the closure with a gear constraint.`,
        );
      }
    }
  });
  return issues;
}

function bindingIssues(robot: RoboticsProject, circuitProject: CircuitProject): string[] {
  const issues: string[] = [];
  const servos = listCircuitServoComponents(circuitProject);
  const hasServoBoundJoint = robot.joints.some((joint) => joint.actuator && (joint.actuator.drive ?? "servo") === "servo");
  if (servos.length === 0 && hasServoBoundJoint) return ["The circuit has no servo components to bind to robot joints."];
  const byId = new Map(servos.map((servo) => [servo.componentId, servo]));
  const actuatedGrippers = robot.links.flatMap((link) =>
    link.parts
      .map((part, partIndex) => ({ link, part, partIndex }))
      .filter((entry) => entry.part.kind === "gripper" && entry.part.actuator !== undefined),
  );
  // DC-motor and stepper joints are driven from their own circuit components and do not consume servos.
  const servoJointCount = robot.joints.filter((joint) => joint.actuator && (joint.actuator.drive ?? "servo") === "servo").length;
  const drivenCount = servoJointCount + actuatedGrippers.length;
  if (drivenCount !== servos.length) {
    if (actuatedGrippers.length === 0) {
      issues.push(`Robot must have exactly ${servos.length} joint${servos.length === 1 ? "" : "s"}, one for each supplied servo component, but it has ${servoJointCount}.`);
    } else {
      issues.push(`Robot must have exactly ${servos.length} driven actuator${servos.length === 1 ? "" : "s"} (${servoJointCount} servo joint${servoJointCount === 1 ? "" : "s"} + ${actuatedGrippers.length} gripper actuator${actuatedGrippers.length === 1 ? "" : "s"}), one for each supplied servo component, but it has ${drivenCount}.`);
    }
  }
  const used = new Map<string, string>();
  const loopLinks = loopConstrainedLinkIds(robot);
  const hasClosureLoop = loopLinks.size > 0;
  robot.joints.forEach((joint, index) => {
    const actuator = joint.actuator;
    if (!actuator) {
      if (hasClosureLoop && (loopLinks.has(joint.parentLinkId) || loopLinks.has(joint.childLinkId))) {
        return; // passive joint inside a closed kinematic loop
      }
      issues.push(`$.joints[${index}].actuator is required: every robot joint must bind a distinct circuit servo component (unactuated joints are allowed only as passive joints inside a closed constraint loop).`);
      return;
    }
    const servo = byId.get(actuator.componentId);
    if ((actuator.drive ?? "servo") === "dcMotor") {
      const motor = circuitProject.components.find((component) => component.id === actuator.componentId && component.type === "dc-motor");
      if (!motor) {
        issues.push(`$.joints[${index}].actuator.componentId "${actuator.componentId}" is not a dc-motor component in the supplied circuit; DC-motor joints must bind a circuit dc-motor component driven by an H-bridge.`);
      } else {
        const previousMotor = used.get(`motor:${actuator.componentId}`);
        if (previousMotor) {
          issues.push(`$.joints[${index}].actuator.componentId "${actuator.componentId}" is already bound to ${previousMotor}; each dc-motor may drive only one joint.`);
        } else {
          used.set(`motor:${actuator.componentId}`, `joint "${joint.id}"`);
        }
      }
      return;
    }
    if (actuator.drive === "stepper") {
      const stepper = circuitProject.components.find((component) => component.id === actuator.componentId && isStepperComponentType(component.type));
      if (!stepper) {
        issues.push(`$.joints[${index}].actuator.componentId "${actuator.componentId}" is not a stepper motor component in the supplied circuit; stepper joints must bind a circuit stepper motor driven by a step/dir or phase driver (stepper-28byj-48, bipolar-stepper-motor, nema17-stepper-17hs4401s).`);
      } else {
        const previousStepper = used.get(`stepper:${actuator.componentId}`);
        if (previousStepper) {
          issues.push(`$.joints[${index}].actuator.componentId "${actuator.componentId}" is already bound to ${previousStepper}; each stepper motor may drive only one joint.`);
        } else {
          used.set(`stepper:${actuator.componentId}`, `joint "${joint.id}"`);
        }
      }
      if (joint.type !== "prismatic" && Math.abs(actuator.offsetDeg - joint.homeDeg) > 1e-6) {
        issues.push(`$.joints[${index}].actuator.offsetDeg is ${actuator.offsetDeg} but must be ${joint.homeDeg} (= homeDeg) for a stepper joint so zero steps hold the home angle.`);
      }
      return;
    }
    if (!servo) {
      issues.push(`$.joints[${index}].actuator.componentId "${actuator.componentId}" is not a supplied circuit servo component. Use exactly one of: ${servos.map((item) => `${item.componentId} (${item.type})`).join(", ")}.`);
      return;
    }
    const existing = used.get(actuator.componentId);
    if (existing) {
      issues.push(`$.joints[${index}].actuator.componentId "${actuator.componentId}" is already bound to ${existing}; each servo component may bind only one joint or gripper actuator.`);
    } else {
      used.set(actuator.componentId, `joint "${joint.id}"`);
    }
    const expectedModel = servo.servoModel;
    if ((actuator.servoModel ?? "generic") !== expectedModel) {
      issues.push(`$.joints[${index}].actuator.servoModel must be "${expectedModel}" to match circuit servo component "${servo.componentId}" (${servo.type}).`);
    }
    if (joint.type === "prismatic") {
      if (actuator.offsetMeters !== undefined) {
        const expectedOffsetMeters = joint.homeMeters - actuator.direction * 90 * (actuator.metersPerDeg ?? 0.001);
        if (Math.abs(actuator.offsetMeters - expectedOffsetMeters) > 1e-9) {
          issues.push(`$.joints[${index}].actuator.offsetMeters must be ${Number(expectedOffsetMeters.toFixed(6))} (= homeMeters - direction * 90 * metersPerDeg) for a prismatic joint.`);
        }
      }
    } else {
      const expectedOffset = joint.homeDeg - actuator.direction * 90;
      if (Math.abs(actuator.offsetDeg - expectedOffset) > 1e-6) {
        issues.push(`$.joints[${index}].actuator.offsetDeg is ${actuator.offsetDeg} but must be ${expectedOffset} (= homeDeg - direction * 90) so a centered 90° servo command holds the home pose.`);
      }
    }
  });
  for (const { link, part, partIndex } of actuatedGrippers) {
    if (part.kind !== "gripper" || !part.actuator) continue;
    const actuator = part.actuator;
    const path = `$.links[${robot.links.indexOf(link)}].parts[${partIndex}].actuator`;
    const servo = byId.get(actuator.componentId);
    if (!servo) {
      issues.push(`${path}.componentId "${actuator.componentId}" is not a supplied circuit servo component. Use exactly one of: ${servos.map((item) => `${item.componentId} (${item.type})`).join(", ")}.`);
      continue;
    }
    const existing = used.get(actuator.componentId);
    if (existing) {
      issues.push(`${path}.componentId "${actuator.componentId}" is already bound to ${existing}; each servo component may bind only one joint or gripper actuator.`);
    } else {
      used.set(actuator.componentId, `gripper on link "${link.id}"`);
    }
    const expectedModel = servo.servoModel;
    if ((actuator.servoModel ?? "generic") !== expectedModel) {
      issues.push(`${path}.servoModel must be "${expectedModel}" to match circuit servo component "${servo.componentId}" (${servo.type}).`);
    }
  }
  for (const servo of servos) {
    if (!used.has(servo.componentId)) {
      issues.push(`Servo component "${servo.componentId}" (${servo.label}) is not bound to any robot joint or gripper actuator; every supplied servo component must be bound exactly once.`);
    }
  }
  return issues;
}

function gripperIssues(robot: RoboticsProject, prompt: string): string[] {
  const issues: string[] = [];
  const requirement = gripperRequirementForPrompt(prompt);
  let gripperCount = 0;
  for (const link of robot.links) {
    gripperCount += link.parts.filter((part) => part.kind === "gripper").length;
  }
  if (requirement === "required" && gripperCount === 0) {
    issues.push("Arm-like robot must include exactly one gripper part (kind \"gripper\") on its end link because the request does not explicitly exclude a gripper.");
  }
  if (requirement === "forbidden" && gripperCount > 0) {
    issues.push("The request explicitly excludes a gripper, so the robot must not include any gripper part.");
  }
  const parentLinks = new Set(robot.joints.map((joint) => joint.parentLinkId));
  for (const link of robot.links) {
    const count = link.parts.filter((part) => part.kind === "gripper").length;
    if (count > 1) {
      issues.push(`Link "${link.id}" has ${count} gripper parts; a link may include at most one gripper part; mount a single gripper on each end link.`);
    }
    if (count > 0 && parentLinks.has(link.id)) {
      issues.push(`Gripper part is on link "${link.id}", which is not an end link (it has a child joint). Mount the gripper on a leaf/end link.`);
    }
  }
  return issues;
}

const JOINT_GEOMETRY_TOLERANCE_M = 0.003;
const JOINT_AUTO_SNAP_LIMIT_M = 0.045;
const SCHEMA_GROUND_TOLERANCE_M = 0.005;
const ROOT_AUTO_GROUND_LIMIT_M = 0.05;
const LINK_PART_TOUCH_TOLERANCE_M = 0.0035;
const CLEVIS_ALIGN_MIN_DOT = 0.98;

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

function nearestPointOnAabb(point: Vec3, box: Aabb): Vec3 {
  return [0, 1, 2].map((axis) => Math.min(box.max[axis], Math.max(box.min[axis], point[axis]))) as Vec3;
}

const formatSnapNumber = (value: number) => String(Number(value.toFixed(4)));
const formatSnapVec = (value: Vec3) => `[${value.map(formatSnapNumber).join(", ")}]`;

/**
 * Schemas require the root link to rest on z=0. Generated robots occasionally
 * sink the base by a centimeter or less; shift the whole root frame
 * (root geometry + joints attached to the root) so descendants move rigidly
 * and contacts stay intact. Large grounding errors remain schema failures.
 */
function snapSmallRootGroundOffset(rawRobot: unknown, warnings: string[]): unknown {
  if (!isRecord(rawRobot) || !Array.isArray(rawRobot.links) || !Array.isArray(rawRobot.joints)) return rawRobot;
  let candidate: RoboticsProject;
  try {
    candidate = structuredClone(rawRobot) as unknown as RoboticsProject;
  } catch {
    return rawRobot;
  }
  try {
    const childIds = new Set<string>();
    for (const joint of candidate.joints) {
      if (isRecord(joint) && typeof joint.childLinkId === "string") childIds.add(joint.childLinkId);
    }
    const roots = candidate.links.filter((link) => isRecord(link) && typeof link.id === "string" && !childIds.has(link.id));
    if (roots.length !== 1) return rawRobot;
    const root = roots[0]!;
    const lowest = linkAabb(root).min[2];
    const offset = -lowest;
    if (Math.abs(offset) <= SCHEMA_GROUND_TOLERANCE_M || Math.abs(offset) > ROOT_AUTO_GROUND_LIMIT_M) return rawRobot;
    for (const part of root.parts) {
      const origin = part.origin ?? [0, 0, 0];
      part.origin = [origin[0], origin[1], origin[2] + offset];
    }
    if (root.centerOfMass) {
      root.centerOfMass = [root.centerOfMass[0], root.centerOfMass[1], root.centerOfMass[2] + offset];
    }
    for (const joint of candidate.joints) {
      if (isRecord(joint) && joint.parentLinkId === root.id && Array.isArray(joint.origin)) {
        joint.origin = [joint.origin[0], joint.origin[1], joint.origin[2] + offset];
      }
    }
    warnings.push(`Shifted robot root "${root.id}" by ${formatSnapVec([0, 0, offset])} to rest on the ground plane (lowest point was ${lowest.toFixed(4)} m).`);
    return candidate;
  } catch {
    return rawRobot;
  }
}

/**
 * Small placement mistakes (for example a joint 1.5 cm above the top of its
 * turret) still produce a floating visual even though MuJoCo can solve the
 * joint. Snap those gaps closed deterministically instead of returning a
 * levitating arm; larger gaps stay validation errors for the repair loop.
 */
function snapSmallJointGaps(robot: RoboticsProject, warnings: string[]): void {
  const linksById = new Map(robot.links.map((link) => [link.id, link]));
  for (const joint of robot.joints) {
    const parent = linksById.get(joint.parentLinkId);
    const child = linksById.get(joint.childLinkId);
    if (!parent || !child) continue;
    // Wheel links mount on an axle at the wheel centre; their anchor is
    // intentionally outboard of the chassis, so gap snapping would pull the
    // wheel into the body. Wheel seating is repaired separately below.
    if (child.parts.some((part) => part.kind === "wheel")) continue;
    try {
      const parentBox = linkAabb(parent, robot.meshAssets);
      const parentDistance = distanceToAabb(joint.origin, parentBox);
      if (parentDistance > JOINT_GEOMETRY_TOLERANCE_M && parentDistance <= JOINT_AUTO_SNAP_LIMIT_M) {
        const snapped = nearestPointOnAabb(joint.origin, parentBox);
        warnings.push(`Snapped joint "${joint.id}" origin from ${formatSnapVec(joint.origin)} to ${formatSnapVec(snapped)} to meet parent link "${parent.id}" geometry.`);
        joint.origin = snapped;
      }
      const childBox = linkAabb(child, robot.meshAssets);
      const childDistance = distanceToAabb([0, 0, 0], childBox);
      if (childDistance > JOINT_GEOMETRY_TOLERANCE_M && childDistance <= JOINT_AUTO_SNAP_LIMIT_M) {
        const nearest = nearestPointOnAabb([0, 0, 0], childBox);
        const delta: Vec3 = [-nearest[0], -nearest[1], -nearest[2]];
        for (const part of child.parts) {
          const origin = part.origin ?? [0, 0, 0];
          part.origin = [origin[0] + delta[0], origin[1] + delta[1], origin[2] + delta[2]];
        }
        if (child.centerOfMass) {
          child.centerOfMass = [
            child.centerOfMass[0] + delta[0],
            child.centerOfMass[1] + delta[1],
            child.centerOfMass[2] + delta[2],
          ];
        }
        warnings.push(`Shifted child link "${child.id}" geometry by ${formatSnapVec(delta)} to meet its joint frame (${childDistance.toFixed(3)} m gap).`);
      }
    } catch {
      // geometryIssues reports bounds that cannot be computed below.
    }
  }
}

function rootLinkOf(robot: RoboticsProject) {
  const childIds = new Set(robot.joints.map((joint) => joint.childLinkId));
  return robot.links.find((link) => !childIds.has(link.id));
}

/**
 * Mobile rovers must carry their wheels on the floor at the home pose. When a
 * wheel joint on the mobile root link sits a small distance off the wheel
 * radius (a frequent generated-robot mistake), shift the wheel axle
 * vertically so the tyre touches z=0 instead of sinking into or floating
 * above the ground.
 */
function repairMobileWheelHeights(robot: RoboticsProject, warnings: string[]): void {
  if (robot.mobile !== true) return;
  const root = rootLinkOf(robot);
  if (!root) return;
  const linksById = new Map(robot.links.map((link) => [link.id, link]));
  const wheelRepairLimitM = 0.08;
  for (const joint of robot.joints) {
    if (joint.parentLinkId !== root.id) continue;
    const child = linksById.get(joint.childLinkId);
    const wheel = child?.parts.find((part) => part.kind === "wheel");
    if (!child || !wheel || wheel.kind !== "wheel") continue;
    const axisLength = Math.hypot(joint.axis[0], joint.axis[1], joint.axis[2]);
    if (!(axisLength > 0) || Math.abs(joint.axis[2] / axisLength) > 0.5) continue;
    const wheelCenterZ = joint.origin[2] + (wheel.origin?.[2] ?? 0);
    const error = wheel.radius - wheelCenterZ;
    if (Math.abs(error) <= SCHEMA_GROUND_TOLERANCE_M || Math.abs(error) > wheelRepairLimitM) continue;
    const previousZ = joint.origin[2];
    const nextZ = Number((previousZ + error).toFixed(6));
    joint.origin = [joint.origin[0], joint.origin[1], nextZ];
    warnings.push(
      `Shifted wheel joint "${joint.id}" vertically (z ${formatSnapNumber(previousZ)} -> ${formatSnapNumber(nextZ)}) so its ${formatSnapNumber(wheel.radius)} m radius wheel rests on the floor (z=0).`,
    );
  }
}

/**
 * Vertical prismatic axes (gantry Z lift, SCARA quill) use the servo torque
 * value as their linear force cap. A default generic servo (1.5) cannot lift
 * a tool carriage that weighs more than ~0.15 kg, so the axis sags or stalls
 * at the bottom even though the geometry is valid. Raise the actuator force
 * cap deterministically above the moving subtree weight with margin.
 */
function repairVerticalPrismaticForce(robot: RoboticsProject, warnings: string[]): void {
  const linksById = new Map(robot.links.map((link) => [link.id, link]));
  const subtreeMass = (childId: string): number => {
    let mass = 0;
    const queue = [childId];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const current = queue.pop()!;
      if (seen.has(current)) continue;
      seen.add(current);
      const link = linksById.get(current);
      if (!link) continue;
      try {
        mass += computeLinkPhysical(link, robot.meshAssets).massKg;
      } catch {
        // ignore malformed links; schema validation reports those separately
      }
      for (const joint of robot.joints) {
        if (joint.parentLinkId === current) queue.push(joint.childLinkId);
      }
    }
    return mass;
  };
  for (const joint of robot.joints) {
    if (joint.type !== "prismatic" || !joint.actuator) continue;
    const axisLength = Math.hypot(joint.axis[0], joint.axis[1], joint.axis[2]);
    if (!(axisLength > 0)) continue;
    const verticalFraction = Math.abs(joint.axis[2] / axisLength);
    if (verticalFraction < 0.3) continue;
    const massKg = subtreeMass(joint.childLinkId);
    const requiredForceN = massKg * 9.81 * verticalFraction * 2.2 + 0.8;
    const currentLimit = resolveServoSpec(joint.actuator.servoModel ?? "generic", {
      maxTorqueNm: joint.actuator.maxTorqueNm,
      maxSpeedDegPerSec: joint.actuator.maxSpeedDegPerSec,
    }).maxTorqueNm;
    if (currentLimit + 1e-9 >= requiredForceN) continue;
    const nextLimit = Math.min(ROBOTICS_LIMITS_MAX_TORQUE, Math.ceil(requiredForceN * 2) / 2);
    joint.actuator.maxTorqueNm = Number(nextLimit.toFixed(2));
    warnings.push(
      `Raised prismatic joint "${joint.id}" actuator.maxTorqueNm from ${formatSnapNumber(currentLimit)} to ${formatSnapNumber(nextLimit)} so its linear force cap can lift the ${massKg.toFixed(3)} kg moving carriage against gravity.`,
    );
  }
}

const ROBOTICS_LIMITS_MAX_TORQUE = 100;

/**
 * U and pan-tilt brackets have their ears on +/-X before rotation. For a
 * shoulder/elbow pitch about Y the ears must lie on +/-Y, otherwise the pivot
 * drum floats through the open side of the bracket. Rotate clean (Z-only)
 * brackets that sit at a horizontal joint so the ears flank the pivot axis.
 */
function alignClevisBrackets(robot: RoboticsProject, warnings: string[]): void {
  const linksById = new Map(robot.links.map((link) => [link.id, link]));
  for (const joint of robot.joints) {
    const parent = linksById.get(joint.parentLinkId);
    if (!parent) continue;
    const horizontal = Math.hypot(joint.axis[0], joint.axis[1]);
    if (horizontal < 0.5) continue;
    const dx = joint.axis[0] / horizontal;
    const dy = joint.axis[1] / horizontal;
    const targetMod = ((Math.atan2(dy, dx) * 180) / Math.PI + 180) % 180;
    for (const part of parent.parts) {
      if (part.kind !== "bracket" || (part.style !== "u" && part.style !== "pan-tilt")) continue;
      let box: Aabb;
      try {
        box = partAabb(part, robot.meshAssets);
      } catch {
        continue;
      }
      if (distanceToAabb(joint.origin, box) > 0.005) continue;
      const rotation = part.rotationDeg ?? [0, 0, 0];
      if (Math.abs(rotation[0]) > 1e-6 || Math.abs(rotation[1]) > 1e-6) continue;
      const rad = (rotation[2] * Math.PI) / 180;
      const alignment = Math.abs(Math.cos(rad) * dx + Math.sin(rad) * dy);
      if (alignment >= CLEVIS_ALIGN_MIN_DOT) continue;
      const currentMod = ((rotation[2] % 180) + 180) % 180;
      let delta = targetMod - currentMod;
      if (delta > 90) delta -= 180;
      if (delta < -90) delta += 180;
      const nextZ = Number((rotation[2] + delta).toFixed(4));
      part.rotationDeg = [0, 0, nextZ];
      warnings.push(`Rotated clevis bracket on link "${parent.id}" (rotationDeg z ${rotation[2]} -> ${nextZ}) so its ears flank joint "${joint.id}" axis [${joint.axis.join(", ")}].`);
    }
  }
}

function axisAlignedRotationDeg(axis: Vec3): Vec3 {
  const length = Math.hypot(axis[0], axis[1], axis[2]);
  if (!(length > 1e-9)) return [0, 0, 0];
  const unit: Vec3 = [axis[0] / length, axis[1] / length, axis[2] / length];
  const pitch = (Math.acos(Math.max(-1, Math.min(1, unit[2]))) * 180) / Math.PI;
  const yaw = Math.abs(unit[0]) < 1e-9 && Math.abs(unit[1]) < 1e-9 ? 0 : (Math.atan2(unit[1], unit[0]) * 180) / Math.PI;
  return [0, Number(pitch.toFixed(4)), Number(yaw.toFixed(4))];
}

/**
 * A pan-tilt head that is only positioned between the bracket ears can look
 * suspended in mid-air when no hub or trunnion reaches the ears. Generated
 * pan-tilt models frequently omit that axle, so add a centered hub disc along
 * the horizontal tilt axis; it visually locks the head into both bracket ears.
 */
function repairPanTiltPivotHardware(robot: RoboticsProject, warnings: string[]): void {
  const linksById = new Map(robot.links.map((link) => [link.id, link]));
  for (const joint of robot.joints) {
    const parent = linksById.get(joint.parentLinkId);
    const child = linksById.get(joint.childLinkId);
    if (!parent || !child) continue;
    const axisLength = Math.hypot(joint.axis[0], joint.axis[1], joint.axis[2]);
    if (!(axisLength > 1e-9)) continue;
    const axis: Vec3 = [joint.axis[0] / axisLength, joint.axis[1] / axisLength, joint.axis[2] / axisLength];
    if (Math.abs(axis[2]) > 0.5) continue;
    const bracket = parent.parts.find((part) => part.kind === "bracket" && part.style === "pan-tilt");
    if (!bracket || bracket.kind !== "bracket") continue;
    const bracketWidth = bracket.width ?? 0.07;
    if (bracketWidth <= 0) continue;
    const capOffsets = child.parts.flatMap((part) => {
      if (part.kind !== "disc") return [];
      const rotatedZ = mat3Vec(mat3FromEulerDeg(part.rotationDeg ?? [0, 0, 0]), [0, 0, 1]);
      if (Math.abs(rotatedZ[0] * axis[0] + rotatedZ[1] * axis[1] + rotatedZ[2] * axis[2]) <= 0.95) return [];
      const origin = part.origin ?? [0, 0, 0];
      return [origin[0] * axis[0] + origin[1] * axis[1] + origin[2] * axis[2]];
    });
    const hasBothCaps = capOffsets.some((offset) => offset >= bracketWidth * 0.35)
      && capOffsets.some((offset) => offset <= -bracketWidth * 0.35);
    if (hasBothCaps) continue;
    const height = bracket.height ?? 0.06;
    const hubRadius = Number(Math.max(0.009, Math.min(0.015, height * 0.22)).toFixed(4));
    const axleLength = Number((bracketWidth * 1.04).toFixed(4));
    const axleRotation = axisAlignedRotationDeg(axis);
    if (!child.parts.some((part) => part.kind === "rod" && Math.abs(part.length - axleLength) < 0.01)) {
      child.parts.push({
        kind: "rod",
        length: axleLength,
        radius: 0.006,
        material: "steel",
        origin: [Number((-axis[0] * axleLength / 2).toFixed(4)), Number((-axis[1] * axleLength / 2).toFixed(4)), Number((-axis[2] * axleLength / 2).toFixed(4))],
        rotationDeg: axleRotation,
      });
    }
    for (const sign of [-1, 1]) {
      const existingCap = capOffsets.some((offset) => sign > 0 ? offset >= bracketWidth * 0.35 : offset <= -bracketWidth * 0.35);
      if (existingCap) continue;
      const distance = bracketWidth / 2 + 0.002;
      child.parts.push({
        kind: "disc",
        radius: hubRadius,
        thickness: 0.008,
        holes: "center",
        material: "steel",
        origin: [Number((axis[0] * distance * sign).toFixed(4)), Number((axis[1] * distance * sign).toFixed(4)), Number((axis[2] * distance * sign).toFixed(4))],
        rotationDeg: axleRotation,
      });
    }
    warnings.push(`Added a pivot axle and bearing caps to link "${child.id}" spanning the pan-tilt bracket ears on "${parent.id}" so the head is visibly attached at joint "${joint.id}".`);
  }
}

function aabbGap(a: Aabb, b: Aabb): number {
  let squared = 0;
  for (let axis = 0; axis < 3; axis += 1) {
    const gap = Math.max(0, a.min[axis] - b.max[axis], b.min[axis] - a.max[axis]);
    squared += gap * gap;
  }
  return Math.sqrt(squared);
}

/**
 * Every part inside one link must be physically connected to the rest of the
 * link. Generated turrets sometimes place the shoulder bracket 1 cm above the
 * slewing disc, leaving a floating part even though every joint passes.
 */
function linkConnectivityIssues(robot: RoboticsProject): string[] {
  const issues: string[] = [];
  robot.links.forEach((link, linkIndex) => {
    if (link.parts.length < 2) return;
    let boxes: Aabb[];
    try {
      boxes = link.parts.map((part) => partAabb(part, robot.meshAssets));
    } catch {
      issues.push(`$.links[${linkIndex}] parts geometry bounds could not be computed for link "${link.id}".`);
      return;
    }
    const reached = new Set<number>([0]);
    const queue = [0];
    while (queue.length) {
      const current = queue.pop()!;
      for (let index = 0; index < boxes.length; index += 1) {
        if (reached.has(index)) continue;
        if (aabbGap(boxes[current], boxes[index]) <= LINK_PART_TOUCH_TOLERANCE_M) {
          reached.add(index);
          queue.push(index);
        }
      }
    }
    if (reached.size === boxes.length) return;
    const floating = link.parts
      .map((part, index) => ({ part, index }))
      .filter(({ index }) => !reached.has(index))
      .map(({ part }) => `${part.kind} at ${formatSnapVec(part.origin ?? [0, 0, 0])}`);
    issues.push(`$.links[${linkIndex}] (link "${link.id}") has disconnected part(s): ${floating.join(", ")} do not touch the rest of the link; all parts in one link must touch or overlap so the link is one rigid body with no floating pieces.`);
  });
  return issues;
}

/**
 * Semantic layout check: a rail part extends along local +Z. For a prismatic
 * axis it must be rotated to line up with that axis (X: [0,90,0], Y:
 * [90,0,0], Z: [0,0,0]) so a horizontal gantry does not render vertical posts.
 */
function railOrientationIssues(robot: RoboticsProject): string[] {
  const issues: string[] = [];
  const linksById = new Map(robot.links.map((link) => [link.id, link]));
  robot.joints.forEach((joint, index) => {
    if (joint.type !== "prismatic") return;
    const parent = linksById.get(joint.parentLinkId);
    if (!parent) return;
    const axisLength = Math.hypot(joint.axis[0], joint.axis[1], joint.axis[2]);
    if (!(axisLength > 0)) return;
    const axis: Vec3 = [joint.axis[0] / axisLength, joint.axis[1] / axisLength, joint.axis[2] / axisLength];
    for (const part of parent.parts) {
      if (part.kind !== "rail") continue;
      const rotation = mat3FromEulerDeg(part.rotationDeg ?? [0, 0, 0]);
      const railAxis = mat3Vec(rotation, [0, 0, 1] as Vec3);
      const alignment = Math.abs(railAxis[0] * axis[0] + railAxis[1] * axis[1] + railAxis[2] * axis[2]);
      if (alignment < 0.95) {
        issues.push(
          `$.joints[${index}] prismatic axis [${joint.axis.join(", ")}] has rail part at ${formatSnapVec(part.origin ?? [0, 0, 0])} on parent link "${parent.id}" oriented ${formatSnapVec(railAxis)} instead of along the joint axis; rotate X rails rotationDeg [0,90,0], Y rails [90,0,0], Z rails [0,0,0] so rails lie along the axis.`,
        );
      }
    }
  });
  return issues;
}

/**
 * Semantic wheel layout checks: wheel parts must spin around the joint axis
 * (cylinder axis aligned with the axle) and wheel axles on the mobile root
 * must seat the wheel on the floor plane at the home pose.
 */
function wheelLayoutIssues(robot: RoboticsProject): string[] {
  const issues: string[] = [];
  const linksById = new Map(robot.links.map((link) => [link.id, link]));
  const root = rootLinkOf(robot);
  robot.joints.forEach((joint, index) => {
    const child = linksById.get(joint.childLinkId);
    const wheels = child?.parts.filter((part) => part.kind === "wheel") ?? [];
    if (!child || wheels.length === 0) return;
    const axisLength = Math.hypot(joint.axis[0], joint.axis[1], joint.axis[2]);
    if (!(axisLength > 0)) return;
    const axis: Vec3 = [joint.axis[0] / axisLength, joint.axis[1] / axisLength, joint.axis[2] / axisLength];
    if (joint.type !== "continuous") {
      issues.push(`$.joints[${index}] drives wheel link "${child.id}" but is type "${joint.type}"; wheel joints must be type "continuous" so wheels can spin without end limits.`);
    }
    if (Math.abs(axis[2]) > 0.5) {
      issues.push(`$.joints[${index}] wheel joint axis [${joint.axis.join(", ")}] is not horizontal; wheels must spin about a horizontal axle (for differential-drive wheels use axis [0,1,0]).`);
    }
    for (const wheel of wheels) {
      if (wheel.kind !== "wheel") continue;
      const rotation = mat3FromEulerDeg(wheel.rotationDeg ?? [0, 0, 0]);
      const cylinderAxis = mat3Vec(rotation, [0, 0, 1] as Vec3);
      const alignment = Math.abs(cylinderAxis[0] * axis[0] + cylinderAxis[1] * axis[1] + cylinderAxis[2] * axis[2]);
      if (alignment < 0.95) {
        issues.push(
          `$.joints[${index}] wheel part on link "${child.id}" is misoriented: its cylinder axis points ${formatSnapVec(cylinderAxis)} instead of along the wheel joint axis [${joint.axis.join(", ")}]. Rotate wheel parts rotationDeg [90,0,0] for Y-axle wheels so the wheel rolls with the axle.`,
        );
      }
      if (robot.mobile === true && root && joint.parentLinkId === root.id && Math.abs(axis[2]) <= 0.5) {
        const centerZ = joint.origin[2] + (wheel.origin?.[2] ?? 0);
        const bottomZ = centerZ - wheel.radius;
        if (Math.abs(bottomZ) > SCHEMA_GROUND_TOLERANCE_M) {
          issues.push(
            `$.joints[${index}] wheel joint "${joint.id}" does not seat its ${formatSnapNumber(wheel.radius)} m radius wheel on the ground: wheel bottom is at z=${formatSnapNumber(bottomZ)} m, expected 0. Set joint origin z so the wheel centre is at z=${formatSnapNumber(wheel.radius)} - wheel part origin z (and mount the axle on the chassis side).`,
          );
        }
      }
    }
  });
  return issues;
}

const PRISMATIC_GUIDE_GAP_TOLERANCE_M = 0.002;
const PRISMATIC_GUIDE_MIN_OVERLAP_M = 0.004;

function projectBoxOnAxis(box: Aabb, axis: Vec3): [number, number] {
  const center: Vec3 = [
    (box.min[0] + box.max[0]) / 2,
    (box.min[1] + box.max[1]) / 2,
    (box.min[2] + box.max[2]) / 2,
  ];
  const half: Vec3 = [
    (box.max[0] - box.min[0]) / 2,
    (box.max[1] - box.min[1]) / 2,
    (box.max[2] - box.min[2]) / 2,
  ];
  const mid = center[0] * axis[0] + center[1] * axis[1] + center[2] * axis[2];
  const radius = Math.abs(axis[0]) * half[0] + Math.abs(axis[1]) * half[1] + Math.abs(axis[2]) * half[2];
  return [mid - radius, mid + radius];
}

/**
 * Semantic guide check for linear axes: a sliding child link must stay
 * visibly connected to its parent across the whole travel range. A gantry
 * Z tool with no vertical guide column (or a SCARA quill that is shorter
 * than its travel) looks like it is flying off when the axis moves.
 */
function prismaticGuideIssues(robot: RoboticsProject): string[] {
  const issues: string[] = [];
  const linksById = new Map(robot.links.map((link) => [link.id, link]));
  robot.joints.forEach((joint, index) => {
    if (joint.type !== "prismatic") return;
    const parent = linksById.get(joint.parentLinkId);
    const child = linksById.get(joint.childLinkId);
    if (!parent || !child) return;
    const length = Math.hypot(joint.axis[0], joint.axis[1], joint.axis[2]);
    if (!(length > 0)) return;
    const axis: Vec3 = [joint.axis[0] / length, joint.axis[1] / length, joint.axis[2] / length];
    let parentBox: Aabb;
    let childBox: Aabb;
    try {
      parentBox = linkAabb(parent, robot.meshAssets);
      childBox = linkAabb(child, robot.meshAssets);
    } catch {
      return;
    }
    const parentRange = projectBoxOnAxis(parentBox, axis);
    const samples = [...new Set([joint.limits.minMeters, joint.homeMeters, joint.limits.maxMeters].map((value) => Number(value.toFixed(6))))];
    for (const travel of samples) {
      const dx = joint.origin[0] + axis[0] * travel;
      const dy = joint.origin[1] + axis[1] * travel;
      const dz = joint.origin[2] + axis[2] * travel;
      const placed: Aabb = {
        min: [childBox.min[0] + dx, childBox.min[1] + dy, childBox.min[2] + dz],
        max: [childBox.max[0] + dx, childBox.max[1] + dy, childBox.max[2] + dz],
      };
      const gap = aabbGap(placed, parentBox);
      const childRange = projectBoxOnAxis(placed, axis);
      const overlap = Math.min(parentRange[1], childRange[1]) - Math.max(parentRange[0], childRange[0]);
      if (gap > PRISMATIC_GUIDE_GAP_TOLERANCE_M || overlap < PRISMATIC_GUIDE_MIN_OVERLAP_M) {
        const axisLabel = Math.abs(axis[0]) > 0.9 ? "X" : Math.abs(axis[1]) > 0.9 ? "Y" : Math.abs(axis[2]) > 0.9 ? "Z" : `[${joint.axis.join(", ")}]`;
        const reason = gap > PRISMATIC_GUIDE_GAP_TOLERANCE_M
          ? `geometry gap of ${gap.toFixed(3)} m`
          : `axial overlap of only ${Math.max(0, overlap).toFixed(3)} m`;
        issues.push(
          `$.joints[${index}] prismatic joint "${joint.id}" child link "${child.id}" detaches from parent "${parent.id}" at ${travel} m travel (${reason}); the carriage would visibly float in mid-air. Keep a guide part on the parent (for example a rail aligned with the ${axisLabel} axis, long enough to cover the full travel plus carriage overlap so at least ${PRISMATIC_GUIDE_MIN_OVERLAP_M} m overlaps at both travel limits) or extend the child carriage/quill so it overlaps the parent at every position.`,
        );
        break;
      }
    }
  });
  return issues;
}

function geometryIssues(robot: RoboticsProject): string[] {
  const issues: string[] = [];
  const linksById = new Map(robot.links.map((link) => [link.id, link]));
  robot.joints.forEach((joint, index) => {
    const parent = linksById.get(joint.parentLinkId);
    const child = linksById.get(joint.childLinkId);
    if (!parent || !child) return;
    try {
      if (child.parts.some((part) => part.kind === "wheel")) {
        // Wheel links attach at the axle centre, which may sit outboard of the
        // chassis; require the wheel geometry itself to touch/overlap the parent.
        const childBox = linkAabb(child, robot.meshAssets);
        const parentBox = linkAabb(parent, robot.meshAssets);
        const placed = {
          min: [childBox.min[0] + joint.origin[0], childBox.min[1] + joint.origin[1], childBox.min[2] + joint.origin[2]] as Vec3,
          max: [childBox.max[0] + joint.origin[0], childBox.max[1] + joint.origin[1], childBox.max[2] + joint.origin[2]] as Vec3,
        };
        const gap = aabbGap(placed, parentBox);
        if (gap > JOINT_GEOMETRY_TOLERANCE_M) {
          issues.push(`$.joints[${index}] wheel link "${child.id}" is ${gap.toFixed(3)} m from parent link "${parent.id}" geometry; mount the wheel so it touches or overlaps the chassis (outside face of the chassis, centred at wheel radius height).`);
        }
      } else {
        const parentDistance = distanceToAabb(joint.origin, linkAabb(parent, robot.meshAssets));
        if (parentDistance > JOINT_GEOMETRY_TOLERANCE_M) {
          issues.push(`$.joints[${index}].origin ${formatSnapVec(joint.origin)} is ${parentDistance.toFixed(3)} m from the geometry of parent link "${parent.id}"; place the joint anchor on the parent link (within ${JOINT_GEOMETRY_TOLERANCE_M} m of its parts).`);
        }
      }
      const childDistance = distanceToAabb([0, 0, 0], linkAabb(child, robot.meshAssets));
      if (childDistance > JOINT_GEOMETRY_TOLERANCE_M) {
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
  const warnings: string[] = [];
  const groundedInput = snapSmallRootGroundOffset(rawRobot, warnings);

  const parsed = safeParseRoboticsProject(groundedInput);
  if (!parsed.success) {
    for (const issue of parsed.issues.slice(0, 24)) {
      issues.push(`${issue.path}: ${issue.message}`);
    }
    return { ok: false, issues: [...new Set(issues)].slice(0, 30) };
  }
  // safeParseRoboticsProject returns the input object; clone before applying
  // deterministic mounting repairs so callers' raw robots stay untouched.
  const robot = structuredClone(parsed.data);
  alignClevisBrackets(robot, warnings);
  repairPanTiltPivotHardware(robot, warnings);
  snapSmallJointGaps(robot, warnings);
  repairMobileWheelHeights(robot, warnings);
  repairVerticalPrismaticForce(robot, warnings);
  inferNonServoActuatorDrives(robot, options.circuitProject, warnings);

  issues.push(...constraintIssues(robot));
  issues.push(...bindingIssues(robot, options.circuitProject));
  issues.push(...gripperIssues(robot, options.prompt));
  issues.push(...linkConnectivityIssues(robot));
  issues.push(...railOrientationIssues(robot));
  issues.push(...wheelLayoutIssues(robot));
  issues.push(...prismaticGuideIssues(robot));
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

  return { ok: true, robot: structuredClone(robot), issues: [], warnings: [...new Set(warnings)].slice(0, 8) };
}
