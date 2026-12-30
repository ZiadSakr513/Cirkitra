import { Euler, Quaternion, Vector3 } from "three";

import type { CircuitProject } from "../circuit/types.ts";
import { resolveComponentBoardPinEndpoints } from "../simulator/circuit-state.ts";
import { MultiBoardSimulator, solveCircuit } from "../simulator/index.ts";
import { resolveJointCommands, SERVO_COMPONENT_TYPES } from "./bridge.ts";
import { ARM_3DOF, ARM_4DOF_GRIPPER, PAN_TILT_2DOF } from "./fixtures.ts";
import {
  isMechanicalPartMaterial,
  MECHANICAL_PART_KINDS,
  safeParseRoboticsProject,
  type RoboticsProject,
  type RoboticsValidationIssue,
  type RobotPart,
  type Vec3,
} from "./schema.ts";

const GEMINI_API_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models";
const DEFAULT_ROBOTICS_CALL_TIMEOUT_MS = 60_000;
const MIN_ROBOTICS_REMAINING_MS = 3_000;
const MAX_ROBOTICS_REPAIRS = 3;
const MAX_ROBOTICS_TRANSIENT_RETRIES = 2;
const ROBOTICS_RETRY_DELAYS_MS = [2_000, 5_000] as const;
const MAX_ROBOTICS_OUTPUT_TOKENS = 6_000;
const MAX_PROMPT_SKETCH_CHARS = 6_000;
const TRANSIENT_PROVIDER_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

let roboticsTestLimits: {
  maxRepairs?: number;
  callTimeoutMs?: number;
  maxTransientRetries?: number;
  retryDelaysMs?: number[];
} | undefined;

/** Test-only override for bounded robotics repair loops, retries and timeouts. */
export function configureRoboticsGenerationTestLimitsForTests(
  limits: {
    maxRepairs?: number;
    callTimeoutMs?: number;
    maxTransientRetries?: number;
    retryDelaysMs?: number[];
  } | undefined,
) {
  if (!limits) {
    roboticsTestLimits = undefined;
    return;
  }
  roboticsTestLimits = {
    ...(limits.maxRepairs !== undefined
      ? { maxRepairs: Math.max(0, Math.min(MAX_ROBOTICS_REPAIRS, Math.floor(limits.maxRepairs))) }
      : {}),
    ...(limits.callTimeoutMs !== undefined ? { callTimeoutMs: Math.max(1, limits.callTimeoutMs) } : {}),
    ...(limits.maxTransientRetries !== undefined
      ? { maxTransientRetries: Math.max(0, Math.min(MAX_ROBOTICS_TRANSIENT_RETRIES, Math.floor(limits.maxTransientRetries))) }
      : {}),
    ...(limits.retryDelaysMs !== undefined
      ? { retryDelaysMs: limits.retryDelaysMs.map((delay) => Math.max(0, Math.min(30_000, Math.floor(delay)))) }
      : {}),
  };
}

function isServoType(type: string): boolean {
  return (SERVO_COMPONENT_TYPES as readonly string[]).includes(type);
}

const ROBOTICS_INTENT = /\b(?:robot(?:ic|ics)?|manipulator|gripper|claw|pan[\s-]*tilt|gimbal|kinematic|\d+\s*-?\s*(?:dof|degrees?\s+of\s+freedom)|degrees?\s+of\s+freedom|servo\s+(?:arm|mechanism|joint|bracket|mount)|robot\s+arm|arm\s+(?:with|using|of)\b|turret)\b/i;

export function hasRoboticsIntent(prompt: string): boolean {
  return ROBOTICS_INTENT.test(prompt);
}

export type RoboticsDecision =
  | { run: true; reason: "requested" | "binding-repair"; previousRobotics?: RoboticsProject }
  | {
      run: false;
      reason: "no-intent" | "no-servos" | "keep-existing" | "intent-without-servos";
      keepPrevious?: RoboticsProject;
      warning?: string;
    };

export interface RoboticsDecisionInput {
  prompt: string;
  project: CircuitProject;
  mode: "create" | "edit";
  previousProject?: CircuitProject;
  previousRobotics?: RoboticsProject | null;
}

const INTENT_WITHOUT_SERVOS_WARNING =
  "A 3D robot needs at least one servo component in the circuit; no 3D robot model was generated.";

function editBrokeBindings(
  robotics: RoboticsProject,
  project: CircuitProject,
  previousProject: CircuitProject | undefined,
): boolean {
  for (const joint of robotics.joints) {
    const actuator = joint.actuator;
    if (!actuator) continue;
    const after = project.components.find((component) => component.id === actuator.componentId);
    if (!after || !isServoType(after.type)) return true;
    if (previousProject) {
      const before = previousProject.components.find((component) => component.id === actuator.componentId);
      if (!before || before.type !== after.type) return true;
    }
  }
  return false;
}

/**
 * Decide whether the post-circuit robotics stage should run, or whether an
 * existing robot model should simply be kept/dropped. Pure and unit-testable.
 */
export function decideRoboticsGeneration(input: RoboticsDecisionInput): RoboticsDecision {
  const { prompt, project, mode, previousProject } = input;
  const previousRobotics = input.previousRobotics ?? null;
  const hasServos = project.components.some((component) => isServoType(component.type));
  const intent = hasRoboticsIntent(prompt);

  if (intent) {
    if (!hasServos) {
      return {
        run: false,
        reason: "intent-without-servos",
        ...(mode === "edit" && previousRobotics ? { keepPrevious: previousRobotics } : {}),
        warning: INTENT_WITHOUT_SERVOS_WARNING,
      };
    }
    return {
      run: true,
      reason: "requested",
      ...(previousRobotics ? { previousRobotics } : {}),
    };
  }

  if (mode === "edit" && previousRobotics) {
    if (editBrokeBindings(previousRobotics, project, previousProject)) {
      if (!hasServos) {
        return { run: false, reason: "no-servos", keepPrevious: previousRobotics, warning: INTENT_WITHOUT_SERVOS_WARNING };
      }
      return { run: true, reason: "binding-repair", previousRobotics };
    }
    return { run: false, reason: "keep-existing", keepPrevious: previousRobotics };
  }

  return { run: false, reason: "no-intent" };
}

const PART_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string" },
    style: { type: "string" },
    material: { type: "string" },
    size: { type: "array", minItems: 3, maxItems: 3, items: { type: "number" } },
    cornerRadius: { type: "number" },
    holes: { type: "string" },
    teeth: { type: "boolean" },
    lighteningHoles: { type: "boolean" },
    length: { type: "number" },
    width: { type: "number" },
    thickness: { type: "number" },
    height: { type: "number" },
    depth: { type: "number" },
    fingerLength: { type: "number" },
    opening: { type: "number" },
    radius: { type: "number" },
    origin: { type: "array", minItems: 3, maxItems: 3, items: { type: "number" } },
    rotationDeg: { type: "array", minItems: 3, maxItems: 3, items: { type: "number" } },
  },
  required: ["kind"],
} as const;

export const ROBOTICS_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    schemaVersion: { type: "integer" },
    name: { type: "string" },
    links: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          parts: {
            type: "array",
            items: PART_OUTPUT_SCHEMA,
          },
        },
        required: ["id", "name", "parts"],
      },
    },
    joints: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          type: { type: "string", enum: ["revolute"] },
          parentLinkId: { type: "string" },
          childLinkId: { type: "string" },
          origin: { type: "array", minItems: 3, maxItems: 3, items: { type: "number" } },
          axis: { type: "array", minItems: 3, maxItems: 3, items: { type: "number" } },
          limits: {
            type: "object",
            properties: {
              minDeg: { type: "number" },
              maxDeg: { type: "number" },
            },
            required: ["minDeg", "maxDeg"],
          },
          homeDeg: { type: "number" },
          actuator: {
            type: "object",
            properties: {
              componentId: { type: "string" },
              direction: { type: "number" },
              offsetDeg: { type: "number" },
            },
            required: ["componentId", "direction", "offsetDeg"],
          },
        },
        required: [
          "id",
          "name",
          "type",
          "parentLinkId",
          "childLinkId",
          "origin",
          "axis",
          "limits",
          "homeDeg",
          "actuator",
        ],
      },
    },
  },
  required: ["schemaVersion", "name", "links", "joints"],
} as const;

const ARCHETYPE_REFERENCES = [
  { archetype: "pan-tilt-2dof", model: PAN_TILT_2DOF },
  { archetype: "arm-3dof", model: ARM_3DOF },
  { archetype: "arm-4dof-gripper", model: ARM_4DOF_GRIPPER },
];

export function roboticsSystemInstruction(): string {
  return `You are Cirkitra's 3D robot-model generator. Given a validated Arduino circuit and the user's request, output ONE kinematic robot model as JSON matching the provided schema. The model is rendered and animated in 3D: every joint rotates when the circuit's servo component it is bound to receives an angle from the sketch. The 3D robot is PURELY MECHANICAL: servos exist only in the circuit; never model servos, horns, PCBs, cameras, lenses, LEDs or wires. Every joint gets automatic mechanical joint hardware (bearing drum, bearing caps, hex bolts) from the renderer.

HARD RULES
- Output only the JSON object. No prose.
- schemaVersion = ${1}. name = short human title of the mechanism (e.g. "3-DOF Robot Arm").
- Units: lengths/translations in meters, angles in degrees. Right-handed frame, +Z up.
- Links form a rooted tree: exactly one root link is not the child of any joint; every other link is the child of exactly one joint. ids match ^[a-z][a-z0-9_]*$ (lowercase; e.g. base, link1, claw_a).
- Joints are revolute only, with type "revolute". They must match the mechanics the user requested (e.g. a 2-DOF pan-tilt has 2 joints; a 3-DOF arm has 3 joints; a gripper jaw adds one joint only if asked). Never invent extra joints that the request did not ask for.
- limits: minDeg < maxDeg, within [-360, 360]; homeDeg must lie inside [minDeg, maxDeg].
- Every joint MUST include actuator { componentId, direction, offsetDeg } that binds it to a DISTINCT servo component from the circuit's servo list (never reuse a componentId across joints, never bind a board, sensor, potentiometer, LED, or any non-servo part).
- CRITICAL: the number of joints MUST NOT exceed the number of distinct servo components in the circuit. If the request adds a gripper or end tool but only gives 3 servos, use 3 joints (or fewer) and mount the gripper as a fixed visual part on the last link — never create a 4th joint unless a 4th distinct servo exists in the circuit.
- DEFAULT GRIPPER: Every robot arm request (any mechanism with a pitch joint) MUST include a gripper end effector on the tool end by default, even when the prompt does not mention a gripper. With a spare servo after the arm joints, add a wrist joint and a gripper child link (as in arm-4dof-gripper); with no spare servo, attach a fixed gripper part at the end of the last arm link (e.g. {"kind":"gripper","fingerLength":0.055,"width":0.066,"opening":0.028,"material":"plastic-dark","origin":[0,0,linkLength]}). Omit the gripper ONLY when the prompt explicitly asks for no gripper or for a different tool/non-arm mechanism (e.g. pan-tilt camera mount, gimbal, sensor head).
- The sketch must already attach each bound servo (servo.attach(pin)); only bind servos that are wired and attached by the provided sketch.
- Mapping: jointDeg = clamp(offsetDeg + direction * servoAngleDeg, minDeg, maxDeg), where servoAngleDeg is 0..180. Choose direction 1 or -1 and offsetDeg so the servo sweep covers the joint range naturally. Examples: limits [-90, 90] with direction 1 → offsetDeg -90; limits [0, 180] → offsetDeg 0; inverted rotation → direction -1.
- For edit requests: start from previousRobotics when provided, preserve unchanged links/joints/bindings, and apply only what the request changes plus any binding repairs required by the edited circuit.

MECHANICAL HARDWARE PARTS CATALOG (every link MUST include parts; raw geometry is not accepted in generated models)
Parts are placed in the link-local frame (+Z up, meters). Optional origin [x,y,z] and rotationDeg [x,y,z] place each part; material is optional (use aluminum, aluminum-dark, aluminum-black, acrylic, plastic-dark, plastic-light, brass, steel or rubber). Every link needs 1–12 parts; total parts ≤ 60. Never model servos or electronics — joint bearings, caps and bolts are added automatically at every joint.
- plate { size:[x,y,z], cornerRadius?, holes?:"none"|"corners"|"grid"|"slot", material? } — flat cut mounting/base plate centered on its own origin with real through-holes; z is thickness (0.004–0.012). Base decks are typically 0.12–0.22 m wide. Put the bottom plate on the base link with its bottom at z=0 (origin [0,0,z/2]).
- disc { radius, thickness?, teeth?, holes?:"none"|"boltCircle"|"center", material? } — round flange/platter centered on its own origin (thickness 0.004–0.008): toothed rotating turntable on the yaw link (teeth:true, holes:"boltCircle", material "aluminum") or static bearing ring on the base (holes:"boltCircle", material "aluminum-dark"); radius 0.02–0.06.
- link { length, width?, thickness?, lighteningHoles?, material? } — clevis arm segment extending from z=0 to z=length. Its z=0 end is a fork (two cheeks) that wraps the parent link's rounded boss; its z=length end is a rounded boss for the child fork. Use length = distance from this link's joint origin to its child joint origin (or tool end), width 0.028–0.045, material "aluminum" or "aluminum-dark", origin [0,0,0].
- strut { length, width?, thickness?, holes?, material? } — vertical shoulder tower with a rounded top boss; place it on the turntable platter with length = shoulder joint z − platter top. Typical length 0.04–0.10, width 0.036–0.05, material "aluminum".
- bracket { style:"u"|"l"|"pan-tilt", width, height, depth, thickness, material? } — cut sheet bracket with real through-holes. "pan-tilt" builds a base plate with two central fork ears; its tilt pivot sits at z = height − 0.013 above the bracket origin (with default ear depth). "u" and "l" are general mounting brackets.
- gripper { fingerLength?, width?, opening?, material? } — mechanical parallel gripper with wrist clevis fork, flange, body, two pivoting jaws, front linkage bars and rubber pads; jaws extend +Z. Default end effector for every arm: put it on a wrist tool link when a spare servo exists, or mount it directly on the last arm link at origin [0,0,linkLength] when no wrist servo exists (fingerLength 0.04–0.07, width 0.055–0.08, opening 0.02–0.04, material "plastic-dark").
- screw { length?, radius?, material? } and standoff { length?, radius?, material? } — fasteners and spacers. Material "rubber" standoffs act as feet (length 0.004, radius 0.008–0.01, origin z=0); brass standoffs are deck spacers (length 0.012–0.02, radius 0.004–0.005); steel screws are optional details.

BASE & ARCHETYPE RECIPES (copy the full part lists — all 11 base parts with origins!)
- ARM BASE on the root link "base" — every arm robot uses ALL of these parts:
  4 × {"kind":"standoff","length":0.004,"radius":0.009,"material":"rubber","origin":[±0.08,±0.06,0]};
  {"kind":"plate","size":[0.2,0.16,0.008],"cornerRadius":0.011,"holes":"corners","material":"aluminum-dark","origin":[0,0,0.008]};
  4 × {"kind":"standoff","length":0.016,"radius":0.0045,"material":"brass","origin":[±0.066,±0.046,0.012]};
  {"kind":"plate","size":[0.16,0.12,0.006],"cornerRadius":0.008,"holes":"grid","material":"aluminum","origin":[0,0,0.031]};
  {"kind":"disc","radius":0.056,"thickness":0.006,"holes":"boltCircle","material":"aluminum-dark","origin":[0,0,0.037]}.
  Its top (z=0.040) is the waist joint origin [0,0,0.04]. If you change a deck's size/z, update the standoffs/origins so every layer stays stacked with no gaps.
- ARM TURRET (yaw child link): {"kind":"disc","radius":0.052,"thickness":0.006,"teeth":true,"holes":"boltCircle","material":"aluminum","origin":[0,0,0.003]} + {"kind":"strut","length":0.07,"width":0.038,"thickness":0.018,"holes":true,"material":"aluminum","origin":[0,0,0.006]}; its top is the shoulder joint origin [0,0,0.076]. Never return a turret with only a disc.
- PAN-TILT BASE: same recipe scaled down — 4 rubber feet at [±0.055,±0.055,0] (length 0.004, radius 0.008); plate 0.14×0.14×0.006 aluminum-dark origin [0,0,0.007]; 4 brass standoffs at [±0.05,±0.05,0.01] (length 0.012, radius 0.004); plate 0.12×0.12×0.005 aluminum origin [0,0,0.0245]; disc radius 0.046 thickness 0.006 holes "boltCircle" material "aluminum-dark" origin [0,0,0.030]. Its top (z=0.033) is the yaw joint origin [0,0,0.033].
- PAN-TILT STAGE (yaw child link): toothed platter {"kind":"disc","radius":0.044,"thickness":0.006,"teeth":true,"holes":"boltCircle","material":"aluminum","origin":[0,0,0.003]} + {"kind":"bracket","style":"pan-tilt","width":0.068,"height":0.05,"depth":0.05,"thickness":0.004,"material":"aluminum","origin":[0,0,0.006]}; the tilt joint origin is [0,0,0.043] with axis [1,0,0] and limits -90..90, homeDeg 0, actuator offsetDeg -90 (head upright at servo 90).
- PAN-TILT HEAD (tilt child link): {"kind":"plate","size":[0.056,0.052,0.016],"cornerRadius":0.008,"holes":"corners","material":"aluminum","origin":[0,0,0],"rotationDeg":[0,90,0]} + {"kind":"plate","size":[0.034,0.034,0.004],"cornerRadius":0.005,"holes":"corners","material":"aluminum-dark","origin":[0,-0.028,0],"rotationDeg":[90,0,0]}. No camera or lens — purely a mechanical mounting head.

PLACEMENT & SCALE RULES
- Copy the matching reference archetype COMPLETELY: every foot, standoff, deck, bearing ring, toothed platter, bracket, strut, link and gripper plate, with its origin, rotationDeg, material, holes/teeth flags. Never return a sparse link (a single plate or disc) or omit origins — a generated model whose parts do not touch each other at the joints is rejected and must be repaired.
- Base link parts sit on the ground (lowest z=0). Keep the robot tabletop-sized: base 0.12–0.22 m wide, link lengths 0.06–0.30 m, total reach ≤ 1.7× base width.
- Link origins coincide with their parent joint origin at angle 0. A link whose child joint is at local z=D must use a link part with length D starting at z=0; a strut reaching a joint at z=D must have length D − platter top.
- Joint axes: vertical yaw → [0,0,1]; shoulder/elbow/wrist pitch → [0,1,0]; pan-tilt tilt → [1,0,0].
- Parts must visibly connect: forks straddle parent bosses, the platter sits on the static ring, the strut starts on the platter, and the head/gripper is centered on the final joint. No floating parts.
- At homeDeg the robot should look assembled and recognizable.
- Use the reference archetypes as scale and part-selection models; adapt joint count, dimensions, and componentIds to the circuit and request.`;
}

function formatIssue(issue: RoboticsValidationIssue): string {
  return `${issue.path}: ${issue.message}`;
}

function buildRoboticsUserContent(options: {
  prompt: string;
  project: CircuitProject;
  previousRobotics?: RoboticsProject;
  previousAttempt?: unknown;
  issues?: string[];
  mode?: "create" | "edit";
}): string {
  const servoComponents = options.project.components
    .filter((component) => isServoType(component.type))
    .map((component) => ({
      componentId: component.id,
      type: component.type,
      label: component.label,
      signalWired: resolveComponentBoardPinEndpoints(options.project, component.id, "SIG").length > 0,
    }));
  const components = options.project.components.slice(0, 80).map((component) => ({
    id: component.id,
    type: component.type,
    label: component.label,
  }));
  const sketch = options.project.code.length > MAX_PROMPT_SKETCH_CHARS
    ? `${options.project.code.slice(0, MAX_PROMPT_SKETCH_CHARS)}\n// ...truncated`
    : options.project.code;
  return JSON.stringify({
    task: "Generate the kinematic 3D robot model for this validated circuit.",
    request: options.prompt,
    circuit: {
      name: options.project.name,
      board: options.project.board,
      servoComponents,
      components,
      sketch,
    },
    referenceArchetypes: ARCHETYPE_REFERENCES,
    ...(options.previousRobotics ? { previousRobotics: options.previousRobotics } : {}),
    ...(options.previousAttempt !== undefined
      ? {
          previousAttempt: options.previousAttempt,
          validationIssues: options.issues ?? [],
          repairInstruction:
            "Return the complete corrected robot JSON. Fix every validation issue above without dropping details the request requires. If the previous attempt was sparse or omitted origins, copy the matching reference archetype parts completely (feet, standoffs, decks, bearing ring, toothed platter, bracket, strut, links, gripper) with explicit origins and materials.",
        }
      : {}),
  });
}

/**
 * Circuit-level binding validation: structural model checks are assumed done.
 * Verifies joints bind real, wired servo components and (optionally) that a
 * short sketch simulation probe actually attaches the bound servos.
 */
interface PartBounds {
  min: Vec3;
  max: Vec3;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Conservative local AABB of a part's geometry (matches the defaults in parts.ts builders). */
function partLocalBounds(part: RobotPart): PartBounds {
  switch (part.kind) {
    case "plate": {
      const [x, y, z] = part.size;
      return { min: [-x / 2, -y / 2, -z / 2], max: [x / 2, y / 2, z / 2] };
    }
    case "disc": {
      const r = part.radius;
      const t = part.thickness ?? 0.006;
      return { min: [-r, -r, -t / 2], max: [r, r, t / 2] };
    }
    case "link": {
      const width = clampNumber(part.width ?? 0.036, 0.022, 0.06);
      const halfCheek = (width + 0.006) / 2;
      return {
        min: [-halfCheek, -0.016, -halfCheek],
        max: [halfCheek, 0.016, part.length + width / 2],
      };
    }
    case "strut": {
      const width = clampNumber(part.width ?? 0.044, 0.022, 0.08);
      const thickness = clampNumber(part.thickness ?? 0.018, 0.008, 0.018);
      return { min: [-width / 2, -thickness / 2, 0], max: [width / 2, thickness / 2, part.length + width / 2] };
    }
    case "bracket": {
      const width = part.width ?? 0.06;
      const height = part.height ?? 0.05;
      const depth = part.depth ?? 0.045;
      return { min: [-width / 2, -depth / 2, 0], max: [width / 2, depth / 2, height] };
    }
    case "gripper": {
      const bodyW = clampNumber(part.width ?? 0.066, 0.04, 0.10);
      const fingerLength = clampNumber(part.fingerLength ?? 0.055, 0.02, 0.12);
      const bodyD = clampNumber(bodyW * 0.46, 0.024, 0.04);
      // Tool head is mounted rotated 90° about Z: wide along Y (jaw opening axis), shallow along X.
      return {
        min: [-Math.max(bodyD / 2, 0.028), -Math.max(bodyW / 2 + 0.006, 0.028), -0.021],
        max: [Math.max(bodyD / 2, 0.028), Math.max(bodyW / 2 + 0.006, 0.028), 0.061 + 0.01 + fingerLength + 0.006],
      };
    }
    case "camera": {
      const w = (part.boardWidth ?? 0.032) + 0.006;
      const h = (part.boardHeight ?? 0.03) + 0.006;
      return { min: [-w / 2, -h / 2, 0], max: [w / 2, h / 2, 0.01] };
    }
    case "screw": {
      const r = part.radius ?? 0.0022;
      const l = (part.length ?? 0.01) + 0.002;
      return { min: [-r, -r, 0], max: [r, r, l] };
    }
    case "standoff": {
      const r = part.radius ?? 0.0025;
      const l = part.length ?? 0.015;
      return { min: [-r, -r, 0], max: [r, r, l] };
    }
  }
}

function partBounds(part: RobotPart): PartBounds {
  const local = partLocalBounds(part);
  const origin = part.origin ?? [0, 0, 0];
  const rot = part.rotationDeg;
  if (!rot || (rot[0] === 0 && rot[1] === 0 && rot[2] === 0)) {
    return {
      min: [local.min[0] + origin[0], local.min[1] + origin[1], local.min[2] + origin[2]],
      max: [local.max[0] + origin[0], local.max[1] + origin[1], local.max[2] + origin[2]],
    };
  }
  const quaternion = new Quaternion().setFromEuler(
    new Euler((rot[0] * Math.PI) / 180, (rot[1] * Math.PI) / 180, (rot[2] * Math.PI) / 180, "XYZ"),
  );
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const x of [local.min[0], local.max[0]]) {
    for (const y of [local.min[1], local.max[1]]) {
      for (const z of [local.min[2], local.max[2]]) {
        const point = new Vector3(x, y, z).applyQuaternion(quaternion);
        const world: Vec3 = [point.x + origin[0], point.y + origin[1], point.z + origin[2]];
        for (let axis = 0; axis < 3; axis += 1) {
          min[axis] = Math.min(min[axis], world[axis]);
          max[axis] = Math.max(max[axis], world[axis]);
        }
      }
    }
  }
  return { min, max };
}

/** Clearance allowed when deciding whether parts meet at a joint (bolts/caps/bevels). */
const PART_MEET_TOLERANCE = 0.012;

function boundsContainPoint(bounds: PartBounds, point: Vec3, tolerance: number): boolean {
  for (let axis = 0; axis < 3; axis += 1) {
    if (point[axis] < bounds.min[axis] - tolerance || point[axis] > bounds.max[axis] + tolerance) return false;
  }
  return true;
}

/**
 * Mechanical assembly checks: a generated robot must be grounded on z=0, and
 * every joint origin must be supported by geometry in both the parent link and
 * the child link. Sparse models that drop feet/standoffs/struts/rings (or their
 * origins) leave floating links and are rejected for a repair attempt.
 */
export function generatedRobotAssemblyIssues(robotics: RoboticsProject): string[] {
  const issues: string[] = [];
  const childLinkIds = new Set(robotics.joints.map((joint) => joint.childLinkId));
  for (const link of robotics.links) {
    if (!link.parts?.length) continue;
    const bounds = link.parts.map((part) => ({ part, bounds: partBounds(part) }));
    if (!childLinkIds.has(link.id)) {
      const lowest = Math.min(...bounds.map((entry) => entry.bounds.min[2]));
      if (lowest < -0.002 || lowest > 0.006) {
        issues.push(
          `Base link "${link.id}" must rest on the ground plane z=0, but its lowest part is at z=${lowest.toFixed(3)}; give base plate/deck parts origin [x,y,thickness/2] and rubber feet origin z=0.`,
        );
      }
    }
    for (const joint of robotics.joints) {
      if (joint.childLinkId === link.id) {
        const childTouchesOrigin = bounds.some((entry) => boundsContainPoint(entry.bounds, [0, 0, 0], PART_MEET_TOLERANCE));
        if (!childTouchesOrigin) {
          issues.push(
            `Link "${link.id}" has no part crossing its joint origin [0,0,0] for joint "${joint.id}"; place the disc/plate/fork part at the link origin (origin [0,0,0]).`,
          );
        }
      }
      if (joint.parentLinkId === link.id) {
        const parentTouchesJoint = bounds.some((entry) => boundsContainPoint(entry.bounds, joint.origin, PART_MEET_TOLERANCE));
        if (!parentTouchesJoint) {
          const highest = Math.max(...bounds.map((entry) => entry.bounds.max[2]));
          issues.push(
            `Joint "${joint.id}" at origin [${joint.origin.map((value) => value.toFixed(3)).join(", ")}] is not supported by parent link "${link.id}" (its parts reach z=${highest.toFixed(3)}); add the missing connecting parts (standoffs, top deck, bearing ring, shoulder strut) with origins so the parent geometry reaches the joint origin.`,
          );
        }
      }
    }
  }
  return issues;
}

const GRIPPER_WORD = /\b(?:gripper|grabber|claw|end[\s-]?effector|jaws?)\b/i;
const NO_GRIPPER_REQUEST = /\b(?:no|without|not|never|skip|omit|remove|avoid|instead\s+of|rather\s+than|don'?t\s+(?:add|include|use|want|put))\b[^.;\n]{0,36}\b(?:gripper|grabber|claw|end[\s-]?effector|jaws?)\b/i;
const ALTERNATE_TOOL_OR_NON_ARM_REQUEST = /\b(?:pan[\s-]?tilt|gimbal|(?:camera|sensor|display|head|neck|turret)\s+(?:mount|stand|holder|head|bracket|platform)|mount\s+only|spotlight|flashlight|laser\s+pointer|pen\s+holder|marker\s+holder|magnet|suction|vacuum|welding|screwdriver|antenna)\b/i;

export type GripperExpectation = "require" | "forbid" | "any";

/** Default end-effector rule: robot arms get a gripper unless the prompt asks otherwise or describes a non-arm tool. */
export function gripperExpectationForPrompt(prompt?: string): GripperExpectation {
  if (!prompt || !prompt.trim()) return "any";
  if (NO_GRIPPER_REQUEST.test(prompt)) return "forbid";
  const mentionsGripper = GRIPPER_WORD.test(prompt);
  if (ALTERNATE_TOOL_OR_NON_ARM_REQUEST.test(prompt) && !mentionsGripper) return "any";
  return "require";
}

function hasPitchJoint(robotics: RoboticsProject): boolean {
  return robotics.joints.some((joint) => {
    const length = Math.hypot(joint.axis[0], joint.axis[1], joint.axis[2]) || 1;
    return Math.abs(joint.axis[1] / length) > 0.8;
  });
}

/** End-effector checks: show a gripper on arm robots by default; honour explicit no-gripper requests. */
export function generatedRobotEndEffectorIssues(robotics: RoboticsProject, prompt?: string): string[] {
  const expectation = gripperExpectationForPrompt(prompt);
  if (expectation === "any") return [];
  const hasGripper = robotics.links.some((link) => link.parts?.some((part) => part.kind === "gripper"));
  if (expectation === "forbid") {
    return hasGripper ? ["The user explicitly asked for no gripper; remove all gripper parts from the robot model."] : [];
  }
  if (!hasPitchJoint(robotics) || hasGripper) return [];
  return [
    "Robot arm is missing its default gripper end effector. Add a gripper part at the tool end: if a spare servo exists add a wrist joint (axis [0,1,0]) with a gripper child link; otherwise mount a fixed gripper part on the last arm link at its end (e.g. origin [0,0,linkLength]) — omit the gripper only when the user explicitly asks for none or another tool.",
  ];
}

/** Generated robots must describe mechanical hardware with `parts` (legacy geometry/electronics are storage-only). */
export function generatedRobotVisualIssues(robotics: RoboticsProject, prompt?: string): string[] {
  const issues: string[] = [];
  for (const link of robotics.links) {
    if (!link.parts?.length) {
      issues.push(`Link "${link.id}" has no hardware parts; give every link realistic mechanical parts (plate, disc, link, strut, bracket, gripper, screw, standoff).`);
      continue;
    }
    for (const part of link.parts) {
      if (!(MECHANICAL_PART_KINDS as readonly string[]).includes(part.kind)) {
        issues.push(`Link "${link.id}" uses legacy part kind "${part.kind}"; the 3D robot is mechanical only — use plate, disc, link, strut, bracket, gripper, screw or standoff.`);
      }
      if (part.material && !isMechanicalPartMaterial(part.material)) {
        issues.push(`Link "${link.id}" uses legacy material "${part.material}"; use a mechanical material (aluminum, aluminum-dark, aluminum-black, acrylic, plastic-dark, plastic-light, brass, steel or rubber).`);
      }
    }
  }
  if (robotics.links.every((link) => link.parts?.length)) {
    issues.push(...generatedRobotAssemblyIssues(robotics));
    issues.push(...generatedRobotEndEffectorIssues(robotics, prompt));
  }
  return issues;
}

export function validateRoboticsBinding(
  robotics: RoboticsProject,
  project: CircuitProject,
  options: { probe?: boolean; prompt?: string } = {},
): string[] {
  const issues: string[] = generatedRobotVisualIssues(robotics, options.prompt);
  if (robotics.joints.length === 0) {
    issues.push("The robot model must contain at least one joint bound to a servo component.");
  }
  const componentById = new Map(project.components.map((component) => [component.id, component]));
  const boundComponents = new Map<string, string>();
  for (const joint of robotics.joints) {
    const actuator = joint.actuator;
    if (!actuator) {
      issues.push(`Joint "${joint.id}" has no actuator binding; bind it to a servo component.`);
      continue;
    }
    const component = componentById.get(actuator.componentId);
    if (!component) {
      issues.push(`Joint "${joint.id}" binds unknown componentId "${actuator.componentId}".`);
      continue;
    }
    if (!isServoType(component.type)) {
      issues.push(`Joint "${joint.id}" binds component "${component.id}" of type "${component.type}", which is not a servo.`);
      continue;
    }
    const duplicateJoint = boundComponents.get(actuator.componentId);
    if (duplicateJoint) {
      issues.push(`Servo component "${actuator.componentId}" is bound by both joint "${duplicateJoint}" and joint "${joint.id}"; each joint needs its own servo.`);
      continue;
    }
    boundComponents.set(actuator.componentId, joint.id);
    if (!resolveComponentBoardPinEndpoints(project, component.id, "SIG").length) {
      issues.push(`Servo component "${component.id}" (joint "${joint.id}") has no wired SIG signal connection.`);
    }
  }

  if (options.probe === false || boundComponents.size === 0) return issues;

  // Short deterministic simulation probe: the bound servos must be attached
  // (and powered when the part reports power) under the provided sketch.
  try {
    const simulator = new MultiBoardSimulator(project.code);
    simulator.attachProject(project);
    simulator.run();
    let snapshot = simulator.getSnapshot();
    for (let step = 0; step < 25; step += 1) {
      const solved = solveCircuit(project, snapshot);
      simulator.applyCircuitState({
        digital: solved.digitalInputs,
        analog: solved.analogInputs,
        components: solved.componentStates,
      });
      simulator.advance(16);
      snapshot = simulator.getSnapshot();
    }
    const commands = resolveJointCommands(project, robotics, snapshot);
    for (const command of commands) {
      if (command.active) continue;
      const joint = robotics.joints.find((candidate) => candidate.id === command.jointId);
      const componentId = joint?.actuator?.componentId;
      if (!componentId || !boundComponents.has(componentId)) continue;
      if (command.reason === "servo-not-attached") {
        issues.push(`Servo component "${componentId}" (joint "${joint?.id}") is not attached by the sketch; call servo.attach() on its wired signal pin.`);
      } else if (command.reason === "unpowered") {
        issues.push(`Servo component "${componentId}" (joint "${joint?.id}") is unpowered; connect its supply and ground.`);
      } else if (command.reason === "servo-not-wired") {
        issues.push(`Servo component "${componentId}" (joint "${joint?.id}") has no wired SIG signal connection.`);
      }
    }
  } catch {
    issues.push("The circuit sketch simulation probe could not run for robot validation.");
  }
  return issues;
}

export interface RoboticsGenerationInput {
  prompt: string;
  project: CircuitProject;
  previousRobotics?: RoboticsProject;
  mode?: "create" | "edit";
  model: string;
  apiKey: string;
  /** Epoch ms deadline shared with the overall generation request. */
  deadline?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (detail: string) => void;
  onProviderUsage?: (inputTokens: number, outputTokens: number) => void;
}

export type RoboticsGenerationResult =
  | { ok: true; robotics: RoboticsProject; repairs: string[] }
  | { ok: false; reason: "invalid" | "provider-error" | "timeout" | "over-budget"; issues: string[] };

type GeminiPayload = {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> };
    finishReason?: string;
  }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
};

function extractResponseText(payload: unknown): { text?: string; finishReason?: string } {
  if (typeof payload !== "object" || payload === null) return {};
  const typed = payload as GeminiPayload;
  const candidate = typed.candidates?.[0];
  const text = (candidate?.content?.parts ?? [])
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("")
    .trim();
  return { text, finishReason: candidate?.finishReason };
}

function parseModelJson(text: string): unknown {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  return JSON.parse(cleaned) as unknown;
}

export async function generateRoboticsProject(input: RoboticsGenerationInput): Promise<RoboticsGenerationResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const deadline = input.deadline ?? Date.now() + DEFAULT_ROBOTICS_CALL_TIMEOUT_MS + 10_000;
  const maxRepairs = roboticsTestLimits?.maxRepairs ?? MAX_ROBOTICS_REPAIRS;
  const callTimeoutCap = roboticsTestLimits?.callTimeoutMs ?? DEFAULT_ROBOTICS_CALL_TIMEOUT_MS;
  const systemInstruction = roboticsSystemInstruction();
  const repairs: string[] = [];
  let previousAttempt: unknown;
  let issues: string[] = [];

  for (let attempt = 0; attempt <= maxRepairs; attempt += 1) {
    const remainingMs = deadline - Date.now();
    if (remainingMs < MIN_ROBOTICS_REMAINING_MS) {
      return {
        ok: false,
        reason: "over-budget",
        issues: issues.length ? issues : ["Not enough request time remained to build the 3D robot model."],
      };
    }
    const userContent = buildRoboticsUserContent({
      prompt: input.prompt,
      project: input.project,
      previousRobotics: input.previousRobotics,
      ...(previousAttempt !== undefined ? { previousAttempt, issues } : {}),
      mode: input.mode,
    });

    const requestBody = JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents: [{ role: "user", parts: [{ text: userContent }] }],
      generationConfig: {
        maxOutputTokens: MAX_ROBOTICS_OUTPUT_TOKENS,
        responseMimeType: "application/json",
        responseJsonSchema: ROBOTICS_RESPONSE_SCHEMA,
      },
    });
    const requestUrl = `${GEMINI_API_BASE_URL}/${encodeURIComponent(input.model)}:generateContent`;
    const maxTransientRetries = roboticsTestLimits?.maxTransientRetries ?? MAX_ROBOTICS_TRANSIENT_RETRIES;
    const retryDelays = roboticsTestLimits?.retryDelaysMs ?? ROBOTICS_RETRY_DELAYS_MS;

    let response: Response | undefined;
    let transientIssues: string[] = [];
    for (let transientAttempt = 0; transientAttempt <= maxTransientRetries; transientAttempt += 1) {
      const remainingForCall = deadline - Date.now();
      if (remainingForCall < MIN_ROBOTICS_REMAINING_MS) {
        return {
          ok: false,
          reason: "over-budget",
          issues: transientIssues.length ? transientIssues : ["Not enough request time remained to build the 3D robot model."],
        };
      }
      const controller = new AbortController();
      let timedOut = false;
      const timeoutMs = Math.max(1, Math.min(callTimeoutCap, remainingForCall - 500));
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const forwardAbort = () => controller.abort();
      if (input.signal?.aborted) controller.abort();
      else input.signal?.addEventListener("abort", forwardAbort, { once: true });

      try {
        response = await fetchImpl(requestUrl, {
          method: "POST",
          headers: {
            "x-goog-api-key": input.apiKey,
            "Content-Type": "application/json",
          },
          body: requestBody,
          signal: controller.signal,
        });
      } catch (error) {
        clearTimeout(timer);
        input.signal?.removeEventListener("abort", forwardAbort);
        if ((error instanceof Error && error.name === "AbortError") || timedOut) {
          return {
            ok: false,
            reason: "timeout",
            issues: ["The 3D robot model request timed out."],
          };
        }
        response = undefined;
        transientIssues = [error instanceof Error ? error.message : "The robot model provider could not be reached."];
      }
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", forwardAbort);

      if (response?.ok) break;
      const retryable = response === undefined || TRANSIENT_PROVIDER_STATUSES.has(response.status);
      if (retryable) transientIssues = [`Gemini returned HTTP ${response?.status ?? "network error"} while building the 3D robot model.`];
      const canRetry = retryable && transientAttempt < maxTransientRetries;
      if (!canRetry) {
        return {
          ok: false,
          reason: "provider-error",
          issues: response
            ? [`Gemini returned HTTP ${response.status} while building the 3D robot model.`]
            : transientIssues,
        };
      }
      const delayMs = retryDelays[Math.min(transientAttempt, retryDelays.length - 1)] ?? 0;
      if (Date.now() + delayMs + MIN_ROBOTICS_REMAINING_MS >= deadline) {
        return {
          ok: false,
          reason: "provider-error",
          issues: response
            ? [`Gemini returned HTTP ${response.status} while building the 3D robot model.`]
            : transientIssues,
        };
      }
      input.onProgress?.("Retrying the 3D robot model shortly.");
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    }
    if (!response || !response.ok) {
      return {
        ok: false,
        reason: "provider-error",
        issues: transientIssues.length ? transientIssues : ["The 3D robot model provider did not return a successful response."],
      };
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
    const usage = (payload as GeminiPayload | undefined)?.usageMetadata;
    if (usage) {
      input.onProviderUsage?.(usage.promptTokenCount ?? 0, usage.candidatesTokenCount ?? 0);
    }

    const { text, finishReason } = extractResponseText(payload);
    if (!text || finishReason === "MAX_TOKENS") {
      issues = [finishReason === "MAX_TOKENS" ? "The robot model response hit the output token limit." : "The robot model response was empty."];
      previousAttempt = text || undefined;
      if (attempt < maxRepairs) {
        input.onProgress?.(`Repairing the 3D robot model (${attempt + 1}/${maxRepairs}).`);
        continue;
      }
      return { ok: false, reason: "invalid", issues };
    }

    let candidate: unknown;
    try {
      candidate = parseModelJson(text);
    } catch {
      issues = ["The robot model response was not valid JSON."];
      previousAttempt = text.slice(0, 8_000);
      if (attempt < maxRepairs) {
        input.onProgress?.(`Repairing the 3D robot model (${attempt + 1}/${maxRepairs}).`);
        continue;
      }
      return { ok: false, reason: "invalid", issues };
    }

    const parsed = safeParseRoboticsProject(candidate);
    if (parsed.success) {
      const bindingIssues = validateRoboticsBinding(parsed.data, input.project, { prompt: input.prompt });
      if (bindingIssues.length === 0) {
        return { ok: true, robotics: parsed.data, repairs };
      }
      issues = bindingIssues;
    } else {
      issues = parsed.issues.slice(0, 20).map(formatIssue);
    }
    previousAttempt = candidate;
    if (attempt < maxRepairs) {
      repairs.push(...issues);
      input.onProgress?.(`Repairing the 3D robot model (${attempt + 1}/${maxRepairs}).`);
    }
  }

  return { ok: false, reason: "invalid", issues };
}

/** Compact one-line server log for the optional robotics stage (no prompt/model text). */
export function logRoboticsStageFailure(result: RoboticsGenerationResult, latencyMs: number) {
  if (result.ok) return;
  console.warn("[ai-robotics-stage]", JSON.stringify({
    reason: result.reason,
    issueCount: result.issues.length,
    issues: result.issues.slice(0, 5).map((issue) => issue.slice(0, 240)),
    latencyMs,
  }));
}
