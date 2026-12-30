import type { RobotPart, RoboticsProject } from "./schema.ts";

/**
 * Validated reference arm models (servo-driven revolute joints).
 * Units: meters, degrees; +Z up. Actuator componentIds are placeholders that
 * tests/generation bind to real servo components in a circuit.
 *
 * Links use the procedural mechanical hardware kit (`parts`): layered bases
 * with feet/standoffs/turntables, clevis arm links with real through-holes,
 * automatic bearing joint modules and a pivoting-linkage gripper. Purely
 * mechanical — no servos, PCBs, lenses, LEDs or wiring are modeled in 3D.
 */

/** Layered maker-arm base: rubber feet → bottom deck → brass standoffs → top deck → bearing ring. */
function layeredBase(options: {
  bottom: [number, number, number];
  top: [number, number, number];
  footRadius: number;
  footHeight: number;
  footInset: number;
  standoffLength: number;
  standoffRadius: number;
  standoffInsetX: number;
  standoffInsetY: number;
  ringRadius: number;
  ringThickness: number;
  topBottomZ: number;
}): { parts: RobotPart[]; waistZ: number } {
  const [bw, bd, bt] = options.bottom;
  const [tw, td, tt] = options.top;
  const parts: RobotPart[] = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      parts.push({
        kind: "standoff",
        length: options.footHeight,
        radius: options.footRadius,
        material: "rubber",
        origin: [sx * (bw / 2 - options.footInset), sy * (bd / 2 - options.footInset), 0],
      });
    }
  }
  parts.push({
    kind: "plate",
    size: [bw, bd, bt],
    cornerRadius: Math.min(0.012, Math.min(bw, bd) * 0.07),
    holes: "corners",
    material: "aluminum-dark",
    origin: [0, 0, options.footHeight + bt / 2],
  });
  const standoffBottomZ = options.footHeight + bt;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      parts.push({
        kind: "standoff",
        length: options.standoffLength,
        radius: options.standoffRadius,
        material: "brass",
        origin: [sx * options.standoffInsetX, sy * options.standoffInsetY, standoffBottomZ],
      });
    }
  }
  parts.push({
    kind: "plate",
    size: [tw, td, tt],
    cornerRadius: Math.min(0.010, Math.min(tw, td) * 0.07),
    holes: "grid",
    material: "aluminum",
    origin: [0, 0, options.topBottomZ + tt / 2],
  });
  const ringBottomZ = options.topBottomZ + tt;
  parts.push({
    kind: "disc",
    radius: options.ringRadius,
    thickness: options.ringThickness,
    holes: "boltCircle",
    material: "aluminum-dark",
    origin: [0, 0, ringBottomZ + options.ringThickness / 2],
  });
  return { parts, waistZ: ringBottomZ + options.ringThickness };
}

const PAN_BASE = layeredBase({
  bottom: [0.14, 0.14, 0.006],
  top: [0.12, 0.12, 0.005],
  footRadius: 0.008,
  footHeight: 0.004,
  footInset: 0.015,
  standoffLength: 0.012,
  standoffRadius: 0.004,
  standoffInsetX: 0.05,
  standoffInsetY: 0.05,
  ringRadius: 0.046,
  ringThickness: 0.006,
  topBottomZ: 0.022,
});

const ARM_BASE = layeredBase({
  bottom: [0.20, 0.16, 0.008],
  top: [0.16, 0.12, 0.006],
  footRadius: 0.009,
  footHeight: 0.004,
  footInset: 0.02,
  standoffLength: 0.016,
  standoffRadius: 0.0045,
  standoffInsetX: 0.066,
  standoffInsetY: 0.046,
  ringRadius: 0.056,
  ringThickness: 0.006,
  topBottomZ: 0.028,
});

export const PAN_TILT_2DOF: RoboticsProject = {
  schemaVersion: 1,
  name: "2-DOF Pan-Tilt",
  links: [
    {
      id: "base",
      name: "Base",
      parts: PAN_BASE.parts,
    },
    {
      id: "yaw_stage",
      name: "Yaw stage",
      parts: [
        {
          kind: "disc",
          radius: 0.044,
          thickness: 0.006,
          teeth: true,
          holes: "boltCircle",
          material: "aluminum",
          origin: [0, 0, 0.003],
        },
        {
          kind: "bracket",
          style: "pan-tilt",
          width: 0.068,
          height: 0.05,
          depth: 0.05,
          thickness: 0.004,
          material: "aluminum",
          origin: [0, 0, 0.006],
        },
      ],
    },
    {
      id: "head",
      name: "Mechanical head",
      parts: [
        {
          kind: "plate",
          size: [0.056, 0.052, 0.016],
          cornerRadius: 0.008,
          holes: "corners",
          material: "aluminum",
          origin: [0, 0, 0],
          rotationDeg: [0, 90, 0],
        },
        {
          kind: "plate",
          size: [0.034, 0.034, 0.004],
          cornerRadius: 0.005,
          holes: "corners",
          material: "aluminum-dark",
          origin: [0, -0.028, 0],
          rotationDeg: [90, 0, 0],
        },
      ],
    },
  ],
  joints: [
    {
      id: "yaw",
      name: "Pan (yaw)",
      type: "revolute",
      parentLinkId: "base",
      childLinkId: "yaw_stage",
      origin: [0, 0, PAN_BASE.waistZ],
      axis: [0, 0, 1],
      limits: { minDeg: 0, maxDeg: 180 },
      homeDeg: 90,
      actuator: { componentId: "servo1", direction: 1, offsetDeg: 0 },
    },
    {
      id: "tilt",
      name: "Tilt",
      type: "revolute",
      parentLinkId: "yaw_stage",
      childLinkId: "head",
      // yaw_stage platter top (0.006) + bracket base (0.004) + pan-tilt ear pivot at 0.037.
      origin: [0, 0, 0.043],
      axis: [1, 0, 0],
      limits: { minDeg: -90, maxDeg: 90 },
      homeDeg: 0,
      actuator: { componentId: "servo2", direction: 1, offsetDeg: -90 },
    },
  ],
};

const ARM_TURRET_PARTS: RobotPart[] = [
  {
    kind: "disc",
    radius: 0.052,
    thickness: 0.006,
    teeth: true,
    holes: "boltCircle",
    material: "aluminum",
    origin: [0, 0, 0.003],
  },
  {
    kind: "strut",
    length: 0.07,
    width: 0.038,
    thickness: 0.018,
    holes: true,
    material: "aluminum",
    origin: [0, 0, 0.006],
  },
];

// Upper-arm link: fork cheeks wrap the strut top boss; web ends at the elbow boss.
const ARM_UPPER_ARM_PARTS: RobotPart[] = [
  { kind: "link", length: 0.15, width: 0.036, material: "aluminum", origin: [0, 0, 0] },
];

// Forearm link: fork cheeks wrap the upper-arm elbow boss; web ends at the wrist boss.
const ARM_FOREARM_LINK_PARTS: RobotPart[] = [
  { kind: "link", length: 0.115, width: 0.032, material: "aluminum", origin: [0, 0, 0] },
];

// Default 3-DOF arm end effector: fixed gripper on the forearm end (no spare wrist servo needed).
const ARM_FOREARM_FIXED_GRIPPER_PARTS: RobotPart[] = [
  ...ARM_FOREARM_LINK_PARTS,
  { kind: "gripper", fingerLength: 0.055, width: 0.066, opening: 0.028, material: "plastic-dark", origin: [0, 0, 0.115] },
];

export const ARM_3DOF: RoboticsProject = {
  schemaVersion: 1,
  name: "3-DOF Robot Arm",
  links: [
    { id: "base", name: "Base", parts: ARM_BASE.parts },
    { id: "turret", name: "Turret", parts: ARM_TURRET_PARTS },
    { id: "upper_arm", name: "Upper arm", parts: ARM_UPPER_ARM_PARTS },
    { id: "forearm", name: "Forearm", parts: ARM_FOREARM_FIXED_GRIPPER_PARTS },
  ],
  joints: [
    {
      id: "waist",
      name: "Waist",
      type: "revolute",
      parentLinkId: "base",
      childLinkId: "turret",
      origin: [0, 0, ARM_BASE.waistZ],
      axis: [0, 0, 1],
      limits: { minDeg: -90, maxDeg: 90 },
      homeDeg: 0,
      actuator: { componentId: "servo1", direction: 1, offsetDeg: -90 },
    },
    {
      id: "shoulder",
      name: "Shoulder",
      type: "revolute",
      parentLinkId: "turret",
      childLinkId: "upper_arm",
      // strut base at platter top 0.006 + strut length 0.070.
      origin: [0, 0, 0.076],
      axis: [0, 1, 0],
      limits: { minDeg: -90, maxDeg: 90 },
      homeDeg: 0,
      actuator: { componentId: "servo2", direction: 1, offsetDeg: -90 },
    },
    {
      id: "elbow",
      name: "Elbow",
      type: "revolute",
      parentLinkId: "upper_arm",
      childLinkId: "forearm",
      origin: [0, 0, 0.15],
      axis: [0, 1, 0],
      limits: { minDeg: 0, maxDeg: 180 },
      homeDeg: 90,
      actuator: { componentId: "servo3", direction: 1, offsetDeg: 0 },
    },
  ],
};

export const ARM_4DOF_GRIPPER: RoboticsProject = {
  schemaVersion: 1,
  name: "4-DOF Arm with Gripper",
  links: [
    ...ARM_3DOF.links.slice(0, 3),
    { id: "forearm", name: "Forearm", parts: ARM_FOREARM_LINK_PARTS },
    {
      id: "gripper",
      name: "Wrist gripper",
      parts: [
        { kind: "gripper", fingerLength: 0.055, width: 0.066, opening: 0.028, material: "plastic-dark", origin: [0, 0, 0] },
      ],
    },
  ],
  joints: [
    ...ARM_3DOF.joints,
    {
      id: "wrist",
      name: "Wrist",
      type: "revolute",
      parentLinkId: "forearm",
      childLinkId: "gripper",
      origin: [0, 0, 0.115],
      axis: [0, 1, 0],
      limits: { minDeg: -90, maxDeg: 90 },
      homeDeg: 0,
      actuator: { componentId: "servo4", direction: 1, offsetDeg: -90 },
    },
  ],
};

/** Legacy geometry-only model kept for renderer fallback and compatibility tests. */
export const LEGACY_GEOMETRY_ROBOT: RoboticsProject = {
  schemaVersion: 1,
  name: "Legacy Block Robot",
  links: [
    {
      id: "base",
      name: "Base",
      geometry: [{ kind: "box", size: [0.12, 0.12, 0.04], origin: [0, 0, 0.02], color: "#3b4758" }],
    },
    {
      id: "arm",
      name: "Arm",
      geometry: [{ kind: "box", size: [0.04, 0.04, 0.2], origin: [0, 0, 0.1], color: "#60a5fa" }],
    },
  ],
  joints: [
    {
      id: "spin",
      name: "Spin",
      type: "revolute",
      parentLinkId: "base",
      childLinkId: "arm",
      origin: [0, 0, 0.04],
      axis: [0, 0, 1],
      limits: { minDeg: -90, maxDeg: 90 },
      homeDeg: 0,
      actuator: { componentId: "servo1", direction: 1, offsetDeg: -90 },
    },
  ],
};

export const VALID_ROBOT_FIXTURES: ReadonlyArray<RoboticsProject> = [
  PAN_TILT_2DOF,
  ARM_3DOF,
  ARM_4DOF_GRIPPER,
];

export function cloneRobotFixture(project: RoboticsProject): RoboticsProject {
  return JSON.parse(JSON.stringify(project)) as RoboticsProject;
}
