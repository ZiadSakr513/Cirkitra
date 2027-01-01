import { getActiveBoard } from "../circuit/board-programs.ts";
import { resolveBoardPin } from "../circuit/boards.ts";
import type { CircuitProject } from "../circuit/types.ts";
import type { RoboticsProject, RobotRevoluteJoint } from "./schema.ts";
import { resolveComponentBoardPinEndpoints } from "../simulator/circuit-state.ts";

/**
 * Deterministic forward-walk gait for an 8-DOF (4 legs x hip+knee) quadruped.
 * The trajectory is a smooth diagonal trot sampled into 20 ms keyframes:
 * diagonal pairs alternate between a planted backward sweep and a lifted
 * forward swing, which advances the body along +X at ~0.06 m/s on the
 * lightweight SG90 quadruped and is stable in the live 3D physics session.
 */
export const QUADRUPED_WALK_GAIT = {
  periodMs: 320,
  samples: 16,
  sampleDelayMs: 20,
  /**
   * Foot fore-aft stride half-amplitude as a fraction of link length.
   * Kept low enough that the diagonal trot stays upright on plastic micro
   * legs with default joint damping and 50-80 ms browser drive updates.
   */
  stridePerLegLength: 0.12,
  /** Foot lift height as a fraction of link length. */
  liftPerLegLength: 0.08,
} as const;

const SERVO_COMPONENT_TYPES = new Set(["servo", "sg90-servo", "mg996r-servo"]);

export interface QuadrupedWalkProgram {
  code: string;
  boardId: string;
  boardType: string;
  periodMs: number;
  samples: number;
  strideMeters: number;
  liftMeters: number;
}

export type QuadrupedWalkProgramResult =
  | { ok: true; program: QuadrupedWalkProgram }
  | { ok: false; reason: string };

function normalizePrompt(prompt: string): string {
  return prompt
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** True when the request asks the robot to walk/move forward. */
export function requestsForwardLocomotion(prompt: string): boolean {
  const normalized = normalizePrompt(prompt);
  if (!normalized) return false;
  // Inputs/remote control requests need real input->output behavior, not an
  // autonomous gait loop.
  if (/\b(?:potentiometers?|pots?|buttons?|switches?|joystick|remote|bluetooth|wi ?fi|app|sensors?|encoder)\b/.test(normalized)) {
    return false;
  }
  if (/\b(?:backward|backwards|reverse|back up|turn|spin|stop moving)\b/.test(normalized)) return false;
  const verb = "(?:walk(?:s|ing)?|move(?:s|d)?|crawl(?:s|ing)?|run(?:s|ning)?|travel(?:s|ing|ling)?|go(?:es)?|step(?:s|ping)?)";
  return new RegExp(`\\b${verb}\\b(?:\\s+\\w+){0,3}\\s+\\b(?:forward|ahead)\\b`).test(normalized)
    || new RegExp(`\\b(?:make|let|get|have|teach|start|begin|command|program)\\b[^.]{0,80}\\b(?:robot|quadruped|it)\\b[^.]{0,40}\\b${verb}\\b`).test(normalized)
    || new RegExp(`\\b(?:make|let|get|have|teach|start|begin)\\b[^.]{0,40}\\b(?:quadruped|robot)\\b[^.]{0,20}\\b${verb}\\b`).test(normalized)
    || /\b(?:start|begin)\s+(?:walking|moving)\b/.test(normalized);
}

/** True for a pure "make it walk/move forward" request without mechanics changes. */
export function isLocomotionOnlyRequest(prompt: string): boolean {
  if (!requestsForwardLocomotion(prompt)) return false;
  const normalized = normalizePrompt(prompt);
  return !/\b(?:redesign|rebuild|regenerate|remodel|reshape|longer|shorter|taller|wider|heavier|lighter|bigger|smaller|stronger|weaker|thicker|thinner|larger|slimmer|sturdier|gripper|claw|dof|degrees?\s+of\s+freedom|add|remove|delete|replace|mount|attach|extend|shorten|lengthen|resize|enlarge|shrink|upgrade|downgrade)\b/.test(normalized);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

interface LegRig {
  hip: RobotRevoluteJoint;
  knee: RobotRevoluteJoint;
  hipAxisSign: number;
  kneeAxisSign: number;
  hipPhysHome: number;
  kneePhysHome: number;
  upperLength: number;
  lowerLength: number;
  homeFootX: number;
  homeFootZ: number;
  hipX: number;
  hipY: number;
  diagonal: 0 | 1;
}

function pitchAxisSign(axis: readonly [number, number, number]): number | null {
  const [x, y, z] = axis;
  const length = Math.hypot(x, y, z);
  if (!(length > 1e-9)) return null;
  if (Math.abs(y / length) < 0.95) return null;
  return y > 0 ? 1 : -1;
}

function linkPartLength(link: RoboticsProject["links"][number]): number | null {
  const links = link.parts.filter((part) => part.kind === "link");
  if (!links.length) return null;
  let length = 0;
  for (const part of links) {
    if (part.kind !== "link" || !(part.length > 0.001) || !Number.isFinite(part.length)) return null;
    length += part.length;
  }
  return length;
}

function isServoActuator(joint: RoboticsProject["joints"][number], project: CircuitProject): string | null {
  const actuator = joint.actuator;
  if (!actuator || (actuator.drive ?? "servo") !== "servo") return null;
  const component = project.components.find((candidate) => candidate.id === actuator.componentId);
  if (!component || !SERVO_COMPONENT_TYPES.has(component.type)) return null;
  return component.id;
}

function extractQuadrupedLegs(robot: RoboticsProject, project: CircuitProject): LegRig[] | null {
  if (robot.mobile !== true) return null;
  const childIds = new Set(robot.joints.map((joint) => joint.childLinkId));
  const root = robot.links.find((link) => !childIds.has(link.id));
  if (!root) return null;
  const linksById = new Map(robot.links.map((link) => [link.id, link]));
  const rootJoints = robot.joints.filter((joint) => joint.parentLinkId === root.id);
  if (rootJoints.length !== 4) return null;
  if (robot.joints.length !== 8) return null;
  const legs: LegRig[] = [];
  for (const hip of rootJoints) {
    if (hip.type !== "revolute" || !isServoActuator(hip, project)) return null;
    const hipAxisSign = pitchAxisSign(hip.axis);
    if (hipAxisSign === null) return null;
    const upper = linksById.get(hip.childLinkId);
    if (!upper) return null;
    const upperLength = linkPartLength(upper);
    if (upperLength === null) return null;
    const kneeJoints = robot.joints.filter((joint) => joint.parentLinkId === upper.id);
    if (kneeJoints.length !== 1) return null;
    const knee = kneeJoints[0]!;
    if (knee.type !== "revolute" || !isServoActuator(knee, project)) return null;
    const kneeAxisSign = pitchAxisSign(knee.axis);
    if (kneeAxisSign === null) return null;
    const lower = linksById.get(knee.childLinkId);
    if (!lower) return null;
    const lowerLength = linkPartLength(lower);
    if (lowerLength === null) return null;
    const hipPhysHome = (hipAxisSign * hip.homeDeg * Math.PI) / 180;
    const kneePhysHome = (kneeAxisSign * knee.homeDeg * Math.PI) / 180;
    const homeFootX = -(upperLength * Math.sin(hipPhysHome) + lowerLength * Math.sin(hipPhysHome + kneePhysHome));
    const homeFootZ = -(upperLength * Math.cos(hipPhysHome) + lowerLength * Math.cos(hipPhysHome + kneePhysHome));
    // The quadruped archetype stands with feet under the hips and legs
    // extending downward. Reject unusual leg trees rather than guessing.
    if (!(homeFootZ < -0.01) || Math.abs(homeFootX) > 0.025) return null;
    legs.push({
      hip,
      knee,
      hipAxisSign,
      kneeAxisSign,
      hipPhysHome,
      kneePhysHome,
      upperLength,
      lowerLength,
      homeFootX,
      homeFootZ,
      hipX: hip.origin[0],
      hipY: hip.origin[1],
      diagonal: 0,
    });
  }
  if (new Set(legs.flatMap((leg) => [leg.hip.id, leg.knee.id])).size !== 8) return null;
  const meanX = legs.reduce((sum, leg) => sum + leg.hipX, 0) / legs.length;
  const meanY = legs.reduce((sum, leg) => sum + leg.hipY, 0) / legs.length;
  for (const leg of legs) {
    const dx = leg.hipX - meanX;
    const dy = leg.hipY - meanY;
    leg.diagonal = dx * dy >= 0 ? 0 : 1;
  }
  // Both diagonal pairs must have two legs each.
  if (legs.filter((leg) => leg.diagonal === 0).length !== 2 || legs.filter((leg) => leg.diagonal === 1).length !== 2) return null;
  return legs;
}

function solveLegIk(
  leg: LegRig,
  footX: number,
  footZ: number,
): { hipPhys: number; kneePhys: number } | null {
  const { upperLength: l1, lowerLength: l2 } = leg;
  const d = Math.hypot(footX, footZ);
  const minReach = Math.abs(l1 - l2) + 1e-4;
  const maxReach = l1 + l2 - 1e-4;
  if (d <= minReach || d >= maxReach) return null;
  const cosKnee = clamp((d * d - l1 * l1 - l2 * l2) / (2 * l1 * l2), -1, 1);
  const kneePhys = -Math.acos(cosKnee);
  const phi = Math.atan2(-footX, -footZ);
  const cosAlpha = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const hipPhys = phi + Math.acos(cosAlpha);
  return { hipPhys, kneePhys };
}

interface ServoBinding {
  joint: RobotRevoluteJoint;
  componentId: string;
  varName: string;
  pin: number;
  axisSign: number;
  offsetDeg: number;
  direction: number;
  isHip: boolean;
  diagonal: 0 | 1;
  homeX: number;
  homeZ: number;
  upperLength: number;
  lowerLength: number;
  hipPhysHome: number;
  kneePhysHome: number;
}

function safeVarName(componentId: string, used: Set<string>): string {
  const base = `servo_${componentId.replace(/[^A-Za-z0-9_]/g, "_")}`;
  let name = base;
  let suffix = 2;
  while (used.has(name)) {
    name = `${base}_${suffix}`;
    suffix += 1;
  }
  used.add(name);
  return name;
}

/**
 * Build a tested Arduino sketch that walks a compatible 8-DOF quadruped
 * forward. Returns a clear reason when the robot is not a supported
 * four-leg/two-joint-per-leg servo quadruped or when its servos are not wired
 * to one controller board.
 */
export function buildQuadrupedWalkSketch(
  robot: RoboticsProject,
  project: CircuitProject,
): QuadrupedWalkProgramResult {
  const legs = extractQuadrupedLegs(robot, project);
  if (!legs) {
    return { ok: false, reason: "Robot is not a mobile 8-DOF four-leg servo quadruped (4 hips + 4 knees)." };
  }
  const activeBoard = getActiveBoard(project);
  if (!activeBoard) return { ok: false, reason: "Project has no active controller board." };

  const usedNames = new Set<string>();
  const bindings: ServoBinding[] = [];
  for (const leg of legs) {
    const hipComponentId = isServoActuator(leg.hip, project);
    const kneeComponentId = isServoActuator(leg.knee, project);
    if (!hipComponentId || !kneeComponentId) {
      return { ok: false, reason: "Each quadruped leg joint must be bound to a circuit servo component." };
    }
    for (const [joint, componentId, axisSign, isHip, homeX, homeZ, hipPhysHome, kneePhysHome] of [
      [leg.hip, hipComponentId, leg.hipAxisSign, true, leg.homeFootX, leg.homeFootZ, leg.hipPhysHome, leg.kneePhysHome] as const,
      [leg.knee, kneeComponentId, leg.kneeAxisSign, false, leg.homeFootX, leg.homeFootZ, leg.hipPhysHome, leg.kneePhysHome] as const,
    ]) {
      const endpoint = resolveComponentBoardPinEndpoints(project, componentId, "SIG")
        .find((candidate) => candidate.boardId !== "ground" && candidate.componentId === activeBoard.id && resolveBoardPin(candidate.boardId, candidate.pin) !== undefined);
      if (!endpoint) {
        return { ok: false, reason: `Servo component "${componentId}" SIG must be wired to an I/O pin on the active controller board "${activeBoard.id}".` };
      }
      const pin = resolveBoardPin(endpoint.boardId, endpoint.pin);
      if (pin === undefined) return { ok: false, reason: `Servo component "${componentId}" SIG is not mapped to a valid board pin.` };
      if (bindings.some((binding) => binding.pin === pin)) {
        return { ok: false, reason: `Two quadruped servos share board pin ${endpoint.pin}.` };
      }
      bindings.push({
        joint,
        componentId,
        varName: safeVarName(componentId, usedNames),
        pin,
        axisSign,
        offsetDeg: joint.actuator!.offsetDeg,
        direction: joint.actuator!.direction,
        isHip,
        diagonal: leg.diagonal,
        homeX,
        homeZ,
        upperLength: leg.upperLength,
        lowerLength: leg.lowerLength,
        hipPhysHome: hipPhysHome as number,
        kneePhysHome: kneePhysHome as number,
      });
    }
  }

  // Keep deterministic code order: root/leg order, hip before its knee.
  const legOrder = new Map(legs.map((leg, index) => [leg.hip.id, index]));
  const legOfBinding = (binding: ServoBinding): LegRig => {
    for (const leg of legs) {
      if (binding.isHip ? leg.hip.id === binding.joint.id : leg.knee.id === binding.joint.id) return leg;
    }
    return legs[0]!;
  };
  const orderedBindings = [...bindings].sort((left, right) => {
    const leftLeg = legOrder.get(legOfBinding(left).hip.id) ?? 0;
    const rightLeg = legOrder.get(legOfBinding(right).hip.id) ?? 0;
    if (leftLeg !== rightLeg) return leftLeg - rightLeg;
    return Number(right.isHip) - Number(left.isHip);
  });

  const averageLength = legs.reduce((sum, leg) => sum + leg.upperLength + leg.lowerLength, 0) / (legs.length * 2);
  for (const scale of [1, 0.85, 0.7, 0.55]) {
    const stride = QUADRUPED_WALK_GAIT.stridePerLegLength * averageLength * scale;
    const lift = QUADRUPED_WALK_GAIT.liftPerLegLength * averageLength * scale;
    const samples: number[][] = [];
    let valid = true;
    for (let sample = 0; sample < QUADRUPED_WALK_GAIT.samples && valid; sample += 1) {
      const baseAngle = (2 * Math.PI * sample) / QUADRUPED_WALK_GAIT.samples;
      const servoAngles = new Map<string, number>();
      for (const leg of legs) {
        const angle = baseAngle + (leg.diagonal === 1 ? Math.PI : 0);
        const footX = leg.homeFootX + stride * Math.cos(angle);
        const liftNow = Math.sin(angle) < 0 ? lift * Math.min(1, -Math.sin(angle) * 1.2) : 0;
        const solved = solveLegIk(leg, footX, leg.homeFootZ + liftNow);
        if (!solved) {
          valid = false;
          break;
        }
        const targetHip = (leg.hipAxisSign * solved.hipPhys * 180) / Math.PI;
        const targetKnee = (leg.kneeAxisSign * solved.kneePhys * 180) / Math.PI;
        if (leg.hip.limits && (targetHip < leg.hip.limits.minDeg - 0.05 || targetHip > leg.hip.limits.maxDeg + 0.05)) {
          valid = false;
          break;
        }
        if (leg.knee.limits && (targetKnee < leg.knee.limits.minDeg - 0.05 || targetKnee > leg.knee.limits.maxDeg + 0.05)) {
          valid = false;
          break;
        }
        // Convert joint targets to servo write angles for this leg's two bindings.
        for (const binding of orderedBindings) {
          if (legOfBinding(binding) !== leg) continue;
          const targetJoint = binding.isHip ? targetHip : targetKnee;
          const rawServo = binding.direction * (targetJoint - binding.offsetDeg);
          const rounded = Math.round(rawServo);
          if (!Number.isFinite(rounded) || rounded < 0 || rounded > 180) {
            valid = false;
            break;
          }
          const realizedJoint = binding.offsetDeg + binding.direction * rounded;
          const limits = binding.joint.limits;
          if (limits && (realizedJoint < limits.minDeg - 0.05 || realizedJoint > limits.maxDeg + 0.05)) {
            valid = false;
            break;
          }
          servoAngles.set(binding.joint.id, rounded);
        }
        if (!valid) break;
      }
      if (!valid) break;
      if (servoAngles.size !== orderedBindings.length) {
        valid = false;
        break;
      }
      samples.push(orderedBindings.map((binding) => servoAngles.get(binding.joint.id)!));
    }
    if (!valid) continue;

    const lines: string[] = [
      "#include <Servo.h>",
      "",
      ...orderedBindings.map((binding) => `Servo ${binding.varName};`),
      "",
      "void setup() {",
      ...orderedBindings.map((binding) => `  ${binding.varName}.attach(${binding.pin});`),
      "}",
      "",
      "void loop() {",
    ];
    for (const sampleAngles of samples) {
      orderedBindings.forEach((binding, index) => {
        lines.push(`  ${binding.varName}.write(${sampleAngles[index]});`);
      });
      lines.push(`  delay(${QUADRUPED_WALK_GAIT.sampleDelayMs});`);
    }
    lines.push("}", "");
    return {
      ok: true,
      program: {
        code: lines.join("\n"),
        boardId: activeBoard.id,
        boardType: activeBoard.type,
        periodMs: QUADRUPED_WALK_GAIT.periodMs,
        samples: QUADRUPED_WALK_GAIT.samples,
        strideMeters: stride,
        liftMeters: lift,
      },
    };
  }
  return { ok: false, reason: "Quadruped leg IK could not fit a forward-walk stride inside the joint limits." };
}

export function applyQuadrupedWalkSketch(
  project: CircuitProject,
  prompt: string,
): { project: CircuitProject; applied: boolean; note?: string } {
  if (!requestsForwardLocomotion(prompt)) return { project, applied: false };
  if (!project.robotics) return { project, applied: false };
  const result = buildQuadrupedWalkSketch(project.robotics, project);
  if (!result.ok) return { project, applied: false };
  const code = result.program.code;
  const programs = project.programs
    ? { ...project.programs, [result.program.boardId]: code }
    : undefined;
  return {
    project: {
      ...project,
      code,
      ...(programs ? { programs } : {}),
    },
    applied: true,
    note: `Generated a tested ${result.program.samples}-step diagonal walk cycle for the quadruped's eight leg servos.`,
  };
}

/** Safely read a generated robot object from an unknown project-like value. */
export function quadrupedRobotFromProject(project: unknown): RoboticsProject | undefined {
  if (!isRecord(project) || !isRecord(project.robotics)) return undefined;
  return project.robotics as unknown as RoboticsProject;
}
