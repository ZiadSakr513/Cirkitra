import { buildMeshSampleProject } from "./mesh.ts";
import {
  ROBOTICS_SCHEMA_VERSION,
  type RoboticsProject,
  type RobotPart,
  type Vec3,
} from "./schema.ts";

function foot(parts: RobotPart[], x: number, y: number, radius = 0.009, height = 0.004): void {
  parts.push({
    kind: "fastener",
    style: "foot",
    radius,
    length: height,
    origin: [x, y, height / 2],
    material: "rubber",
  });
}

function standoff(parts: RobotPart[], x: number, y: number, bottomZ: number, length: number, radius = 0.004): void {
  parts.push({
    kind: "fastener",
    style: "standoff",
    radius,
    length,
    origin: [x, y, bottomZ + length / 2],
    material: "brass",
  });
}

function baseDeck(x: number, y: number, plateThickness: number, standoffLength: number): RobotPart[] {
  const parts: RobotPart[] = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      foot(parts, sx * (x / 2 - 0.025), sy * (y / 2 - 0.02));
    }
  }
  const bottomThickness = 0.008;
  const bottomCenterZ = 0.004 + bottomThickness / 2;
  parts.push({
    kind: "plate",
    size: [x, y, bottomThickness],
    cornerRadius: 0.01,
    holes: "grid",
    material: "acrylic",
    origin: [0, 0, bottomCenterZ],
  });
  const standoffBottom = 0.004 + bottomThickness;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      standoff(parts, sx * (x / 2 - 0.018), sy * (y / 2 - 0.018), standoffBottom, standoffLength);
    }
  }
  const topPlateCenterZ = standoffBottom + standoffLength + plateThickness / 2;
  parts.push({
    kind: "plate",
    size: [x, y, plateThickness],
    cornerRadius: 0.01,
    holes: "corners",
    material: "acrylic",
    origin: [0, 0, topPlateCenterZ],
  });
  return parts;
}

function baseDeckTop(x: number, y: number, plateThickness: number, standoffLength: number): number {
  return 0.004 + 0.008 + standoffLength + plateThickness;
}

const PAN_TILT_2DOF: RoboticsProject = {
  schemaVersion: ROBOTICS_SCHEMA_VERSION,
  name: "Pan-tilt 2-DOF",
  links: [
    {
      id: "base",
      name: "Base",
      parts: [
        ...baseDeck(0.14, 0.10, 0.006, 0.026),
        {
          kind: "disc",
          radius: 0.042,
          thickness: 0.008,
          holes: "boltCircle",
          material: "aluminum",
          origin: [0, 0, 0.046],
        },
      ],
    },
    {
      id: "yaw_stage",
      name: "Yaw stage and yoke",
      parts: [
        {
          kind: "disc",
          radius: 0.04,
          thickness: 0.008,
          teeth: true,
          holes: "center",
          material: "aluminum",
          origin: [0, 0, 0.004],
        },
        {
          kind: "bracket",
          style: "pan-tilt",
          width: 0.064,
          height: 0.062,
          depth: 0.044,
          thickness: 0.004,
          material: "aluminum",
          origin: [0, 0, 0.039],
        },
      ],
    },
    {
      id: "head",
      name: "Tilt head",
      parts: [
        {
          kind: "plate",
          size: [0.012, 0.052, 0.04],
          cornerRadius: 0.004,
          holes: "corners",
          material: "aluminum",
          origin: [0, 0, 0.006],
        },
        {
          kind: "plate",
          size: [0.028, 0.008, 0.028],
          cornerRadius: 0.003,
          holes: "corners",
          material: "aluminum",
          origin: [0, -0.028, 0.006],
        },
        {
          kind: "rod",
          length: 0.0666,
          radius: 0.006,
          material: "steel",
          origin: [-0.0333, 0, 0],
          rotationDeg: [0, 90, 0],
        },
        {
          kind: "disc",
          radius: 0.0136,
          thickness: 0.008,
          holes: "center",
          material: "steel",
          origin: [-0.034, 0, 0],
          rotationDeg: [0, 90, 0],
        },
        {
          kind: "disc",
          radius: 0.0136,
          thickness: 0.008,
          holes: "center",
          material: "steel",
          origin: [0.034, 0, 0],
          rotationDeg: [0, 90, 0],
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
      origin: [0, 0, 0.05],
      axis: [0, 0, 1],
      limits: { minDeg: -90, maxDeg: 90 },
      homeDeg: 0,
      damping: 0.03,
      armature: 0.005,
      frictionLoss: 0.004,
      actuator: {
        componentId: "servo_yaw",
        direction: 1,
        offsetDeg: -90,
        servoModel: "sg90",
      },
    },
    {
      id: "tilt",
      name: "Tilt",
      type: "revolute",
      parentLinkId: "yaw_stage",
      childLinkId: "head",
      origin: [0, 0, 0.07],
      axis: [1, 0, 0],
      limits: { minDeg: -60, maxDeg: 60 },
      homeDeg: 0,
      damping: 0.02,
      armature: 0.004,
      frictionLoss: 0.004,
      actuator: {
        componentId: "servo_tilt",
        direction: 1,
        offsetDeg: -90,
        servoModel: "sg90",
      },
    },
  ],
};

const TURRET_DISC_THICKNESS = 0.012;

/**
 * MeArm/Dobot-class turret: a slewing disc resting on the base deck and a
 * U-bracket shoulder clevis rotated 90 degrees so its ears lie on +/-Y,
 * flanking the upper arm across the pitch pivot.
 */
function armTurret(towerWidth: number, towerHeight: number): RobotPart[] {
  return [
    {
      kind: "disc",
      radius: 0.038,
      thickness: TURRET_DISC_THICKNESS,
      teeth: true,
      holes: "boltCircle",
      material: "aluminum",
      origin: [0, 0, TURRET_DISC_THICKNESS / 2],
    },
    {
      kind: "bracket",
      style: "u",
      width: towerWidth,
      height: towerHeight,
      depth: 0.06,
      thickness: 0.006,
      material: "aluminum",
      rotationDeg: [0, 0, 90],
      origin: [0, 0, TURRET_DISC_THICKNESS + towerHeight / 2],
    },
  ];
}

/** Shoulder pivot sits inside the clevis, 72% up the bracket ears. */
function armShoulderHeight(towerHeight: number): number {
  return TURRET_DISC_THICKNESS + towerHeight * 0.72;
}

function armBase(): RobotPart[] {
  const parts = baseDeck(0.2, 0.16, 0.008, 0.028);
  const deckTop = baseDeckTop(0.2, 0.16, 0.008, 0.028);
  parts.push({
    kind: "disc",
    radius: 0.038,
    thickness: 0.008,
    holes: "boltCircle",
    material: "aluminum",
    origin: [0, 0, deckTop + 0.004],
  });
  return parts;
}

const ARM_BASE_TOP = baseDeckTop(0.2, 0.16, 0.008, 0.028) + 0.008; // 0.056 m

const ARM_TURRET_3DOF = { width: 0.09, height: 0.06 };

const ARM_3DOF: RoboticsProject = {
  schemaVersion: ROBOTICS_SCHEMA_VERSION,
  name: "3-DOF Robot Arm",
  links: [
    { id: "base", name: "Base", parts: armBase() },
    { id: "turret", name: "Turret and shoulder tower", parts: armTurret(ARM_TURRET_3DOF.width, ARM_TURRET_3DOF.height) },
    {
      id: "upper_arm",
      name: "Upper arm",
      parts: [
        {
          kind: "link",
          length: 0.145,
          width: 0.048,
          thickness: 0.02,
          lighteningHoles: true,
          material: "aluminum",
        },
      ],
    },
    {
      id: "forearm",
      name: "Forearm with fixed gripper",
      parts: [
        {
          kind: "link",
          length: 0.125,
          width: 0.038,
          thickness: 0.018,
          lighteningHoles: true,
          material: "aluminum",
        },
        {
          kind: "gripper",
          fingerLength: 0.06,
          width: 0.056,
          opening: 0.036,
          material: "plastic",
          origin: [0, 0, 0.125],
        },
      ],
    },
  ],
  joints: [
    {
      id: "waist",
      name: "Waist",
      type: "revolute",
      parentLinkId: "base",
      childLinkId: "turret",
      origin: [0, 0, ARM_BASE_TOP],
      axis: [0, 0, 1],
      limits: { minDeg: -90, maxDeg: 90 },
      homeDeg: 0,
      damping: 0.03,
      armature: 0.005,
      frictionLoss: 0.004,
      actuator: {
        componentId: "servo_waist",
        direction: 1,
        offsetDeg: -90,
        servoModel: "sg90",
      },
    },
    {
      id: "shoulder",
      name: "Shoulder",
      type: "revolute",
      parentLinkId: "turret",
      childLinkId: "upper_arm",
      origin: [0, 0, armShoulderHeight(ARM_TURRET_3DOF.height)],
      axis: [0, 1, 0],
      limits: { minDeg: -100, maxDeg: 100 },
      homeDeg: 0,
      damping: 0.025,
      armature: 0.006,
      frictionLoss: 0.006,
      actuator: {
        componentId: "servo_shoulder",
        direction: 1,
        offsetDeg: -90,
        servoModel: "mg996r",
      },
    },
    {
      id: "elbow",
      name: "Elbow",
      type: "revolute",
      parentLinkId: "upper_arm",
      childLinkId: "forearm",
      origin: [0, 0, 0.145],
      axis: [0, 1, 0],
      limits: { minDeg: -10, maxDeg: 140 },
      homeDeg: 90,
      damping: 0.02,
      armature: 0.005,
      frictionLoss: 0.005,
      actuator: {
        componentId: "servo_elbow",
        direction: 1,
        offsetDeg: 0,
        servoModel: "mg996r",
      },
    },
  ],
};

const ARM_TURRET_4DOF = { width: 0.088, height: 0.058 };

const ARM_4DOF_GRIPPER: RoboticsProject = {
  schemaVersion: ROBOTICS_SCHEMA_VERSION,
  name: "4-DOF Robot Arm with Gripper",
  links: [
    { id: "base", name: "Base", parts: armBase() },
    { id: "turret", name: "Turret and shoulder tower", parts: armTurret(ARM_TURRET_4DOF.width, ARM_TURRET_4DOF.height) },
    {
      id: "upper_arm",
      name: "Upper arm",
      parts: [
        {
          kind: "link",
          length: 0.145,
          width: 0.046,
          thickness: 0.02,
          lighteningHoles: true,
          material: "aluminum",
        },
      ],
    },
    {
      id: "forearm",
      name: "Forearm",
      parts: [
        {
          kind: "link",
          length: 0.115,
          width: 0.036,
          thickness: 0.018,
          lighteningHoles: true,
          material: "aluminum",
        },
      ],
    },
    {
      id: "wrist",
      name: "Wrist and gripper",
      parts: [
        {
          kind: "disc",
          radius: 0.019,
          thickness: 0.006,
          holes: "center",
          material: "aluminum",
          origin: [0, 0, 0.003],
        },
        {
          kind: "gripper",
          fingerLength: 0.055,
          width: 0.052,
          opening: 0.032,
          material: "plastic",
          origin: [0, 0, 0.006],
        },
      ],
    },
  ],
  joints: [
    {
      id: "waist",
      name: "Waist",
      type: "revolute",
      parentLinkId: "base",
      childLinkId: "turret",
      origin: [0, 0, ARM_BASE_TOP],
      axis: [0, 0, 1],
      limits: { minDeg: -90, maxDeg: 90 },
      homeDeg: 0,
      damping: 0.03,
      armature: 0.005,
      frictionLoss: 0.004,
      actuator: {
        componentId: "servo_waist",
        direction: 1,
        offsetDeg: -90,
        servoModel: "sg90",
      },
    },
    {
      id: "shoulder",
      name: "Shoulder",
      type: "revolute",
      parentLinkId: "turret",
      childLinkId: "upper_arm",
      origin: [0, 0, armShoulderHeight(ARM_TURRET_4DOF.height)],
      axis: [0, 1, 0],
      limits: { minDeg: -100, maxDeg: 100 },
      homeDeg: 0,
      damping: 0.025,
      armature: 0.006,
      frictionLoss: 0.006,
      actuator: {
        componentId: "servo_shoulder",
        direction: 1,
        offsetDeg: -90,
        servoModel: "mg996r",
      },
    },
    {
      id: "elbow",
      name: "Elbow",
      type: "revolute",
      parentLinkId: "upper_arm",
      childLinkId: "forearm",
      origin: [0, 0, 0.145],
      axis: [0, 1, 0],
      limits: { minDeg: -10, maxDeg: 140 },
      homeDeg: 90,
      damping: 0.02,
      armature: 0.005,
      frictionLoss: 0.005,
      actuator: {
        componentId: "servo_elbow",
        direction: 1,
        offsetDeg: 0,
        servoModel: "mg996r",
      },
    },
    {
      id: "wrist",
      name: "Wrist roll",
      type: "revolute",
      parentLinkId: "forearm",
      childLinkId: "wrist",
      origin: [0, 0, 0.115],
      axis: [0, 0, 1],
      limits: { minDeg: -90, maxDeg: 90 },
      homeDeg: 0,
      damping: 0.02,
      armature: 0.004,
      frictionLoss: 0.004,
      actuator: {
        componentId: "servo_wrist",
        direction: 1,
        offsetDeg: -90,
        servoModel: "sg90",
      },
    },
  ],
};

const ARM_6DOF: RoboticsProject = {
  schemaVersion: ROBOTICS_SCHEMA_VERSION,
  name: "6-DOF Industrial Robot Arm",
  links: [
    { id: "base", name: "Base", parts: armBase() },
    { id: "turret", name: "Turret and shoulder tower", parts: armTurret(0.09, 0.06) },
    {
      id: "upper_arm",
      name: "Upper arm",
      parts: [
        {
          kind: "link",
          length: 0.14,
          width: 0.046,
          thickness: 0.02,
          lighteningHoles: true,
          material: "aluminum",
        },
      ],
    },
    {
      id: "forearm",
      name: "Forearm",
      parts: [
        {
          kind: "link",
          length: 0.11,
          width: 0.036,
          thickness: 0.018,
          lighteningHoles: true,
          material: "aluminum",
        },
      ],
    },
    {
      id: "wrist_roll",
      name: "Wrist roll hub",
      parts: [
        {
          kind: "disc",
          radius: 0.022,
          thickness: 0.018,
          holes: "center",
          material: "aluminum",
          origin: [0, 0, 0.009],
        },
        {
          kind: "link",
          length: 0.024,
          width: 0.026,
          thickness: 0.018,
          lighteningHoles: false,
          material: "aluminum",
        },
      ],
    },
    {
      id: "wrist_pitch",
      name: "Wrist pitch yoke",
      parts: [
        {
          kind: "disc",
          radius: 0.016,
          thickness: 0.016,
          holes: "center",
          material: "aluminum",
          origin: [0, 0, 0.008],
        },
        {
          kind: "link",
          length: 0.028,
          width: 0.028,
          thickness: 0.018,
          lighteningHoles: false,
          material: "aluminum",
        },
      ],
    },
    {
      id: "tool",
      name: "Tool flange and gripper",
      parts: [
        {
          kind: "disc",
          radius: 0.018,
          thickness: 0.006,
          holes: "center",
          material: "aluminum",
          origin: [0, 0, 0.003],
        },
        {
          kind: "gripper",
          fingerLength: 0.054,
          width: 0.05,
          opening: 0.032,
          material: "plastic",
          origin: [0, 0, 0.006],
        },
      ],
    },
  ],
  joints: [
    {
      id: "waist",
      name: "Waist",
      type: "revolute",
      parentLinkId: "base",
      childLinkId: "turret",
      origin: [0, 0, ARM_BASE_TOP],
      axis: [0, 0, 1],
      limits: { minDeg: -90, maxDeg: 90 },
      homeDeg: 0,
      damping: 0.03,
      armature: 0.005,
      frictionLoss: 0.004,
      actuator: {
        componentId: "servo_waist",
        direction: 1,
        offsetDeg: -90,
        servoModel: "generic",
      },
    },
    {
      id: "shoulder",
      name: "Shoulder",
      type: "revolute",
      parentLinkId: "turret",
      childLinkId: "upper_arm",
      origin: [0, 0, armShoulderHeight(0.06)],
      axis: [0, 1, 0],
      limits: { minDeg: -100, maxDeg: 100 },
      homeDeg: 0,
      damping: 0.025,
      armature: 0.006,
      frictionLoss: 0.006,
      actuator: {
        componentId: "servo_shoulder",
        direction: 1,
        offsetDeg: -90,
        servoModel: "generic",
      },
    },
    {
      id: "elbow",
      name: "Elbow",
      type: "revolute",
      parentLinkId: "upper_arm",
      childLinkId: "forearm",
      origin: [0, 0, 0.14],
      axis: [0, 1, 0],
      limits: { minDeg: -10, maxDeg: 140 },
      homeDeg: 90,
      damping: 0.02,
      armature: 0.005,
      frictionLoss: 0.005,
      actuator: {
        componentId: "servo_elbow",
        direction: 1,
        offsetDeg: 0,
        servoModel: "generic",
      },
    },
    {
      id: "wrist_roll",
      name: "Wrist roll",
      type: "revolute",
      parentLinkId: "forearm",
      childLinkId: "wrist_roll",
      origin: [0, 0, 0.11],
      axis: [0, 0, 1],
      limits: { minDeg: -180, maxDeg: 180 },
      homeDeg: 0,
      damping: 0.015,
      armature: 0.003,
      frictionLoss: 0.003,
      actuator: {
        componentId: "servo_wrist_roll",
        direction: 1,
        offsetDeg: -90,
        servoModel: "generic",
      },
    },
    {
      id: "wrist_pitch",
      name: "Wrist pitch",
      type: "revolute",
      parentLinkId: "wrist_roll",
      childLinkId: "wrist_pitch",
      origin: [0, 0, 0.024],
      axis: [0, 1, 0],
      limits: { minDeg: -90, maxDeg: 90 },
      homeDeg: 0,
      damping: 0.015,
      armature: 0.003,
      frictionLoss: 0.003,
      actuator: {
        componentId: "servo_wrist_pitch",
        direction: 1,
        offsetDeg: -90,
        servoModel: "generic",
      },
    },
    {
      id: "tool_roll",
      name: "Tool roll",
      type: "revolute",
      parentLinkId: "wrist_pitch",
      childLinkId: "tool",
      origin: [0, 0, 0.028],
      axis: [0, 0, 1],
      limits: { minDeg: -180, maxDeg: 180 },
      homeDeg: 0,
      damping: 0.012,
      armature: 0.003,
      frictionLoss: 0.003,
      actuator: {
        componentId: "servo_tool_roll",
        direction: 1,
        offsetDeg: -90,
        servoModel: "generic",
      },
    },
  ],
};

function servoActuator(componentId: string, options: { direction?: 1 | -1; offsetDeg?: number; servoModel?: "sg90" | "mg996r" | "generic"; metersPerDeg?: number; maxTorqueNm?: number } = {}) {
  return {
    componentId,
    direction: options.direction ?? 1,
    offsetDeg: options.offsetDeg ?? -90,
    servoModel: options.servoModel ?? "generic",
    ...(options.metersPerDeg !== undefined ? { metersPerDeg: options.metersPerDeg } : {}),
    ...(options.maxTorqueNm !== undefined ? { maxTorqueNm: options.maxTorqueNm } : {}),
  };
}

/** Phase 9A proof: Cartesian pick-and-place stage (3 prismatic axes). */
const CARTESIAN_3DOF: RoboticsProject = {
  schemaVersion: ROBOTICS_SCHEMA_VERSION,
  name: "Cartesian 3-DOF Gantry",
  links: [
    {
      id: "frame",
      name: "Gantry frame and X rails",
      parts: [
        { kind: "plate", size: [0.32, 0.30, 0.012], cornerRadius: 0.008, holes: "corners", material: "aluminum", origin: [0, 0, 0.006] },
        { kind: "rail", length: 0.28, width: 0.02, height: 0.016, material: "steel", rotationDeg: [0, 90, 0], origin: [-0.14, -0.10, 0.020] },
        { kind: "rail", length: 0.28, width: 0.02, height: 0.016, material: "steel", rotationDeg: [0, 90, 0], origin: [-0.14, 0.10, 0.020] },
      ],
    },
    {
      id: "x_carriage",
      name: "X carriage",
      parts: [
        { kind: "plate", size: [0.14, 0.26, 0.014], cornerRadius: 0.006, holes: "corners", material: "aluminum", origin: [0, 0, 0.007] },
        { kind: "rail", length: 0.22, width: 0.018, height: 0.012, material: "steel", rotationDeg: [90, 0, 0], origin: [-0.055, 0.11, 0.020] },
        { kind: "rail", length: 0.22, width: 0.018, height: 0.012, material: "steel", rotationDeg: [90, 0, 0], origin: [0.055, 0.11, 0.020] },
      ],
    },
    {
      id: "y_carriage",
      name: "Y carriage with Z guide column",
      parts: [
        { kind: "plate", size: [0.12, 0.12, 0.012], cornerRadius: 0.005, holes: "corners", material: "aluminum", origin: [0, 0, 0.006] },
        // Fixed vertical guide column on the Y carriage. The Z tool carriage
        // slides along it from z=0..0.09 and always overlaps it.
        { kind: "rail", length: 0.13, width: 0.022, height: 0.022, material: "steel", origin: [0, 0, 0] },
      ],
    },
    {
      id: "z_tool",
      name: "Z tool carriage",
      parts: [
        { kind: "plate", size: [0.07, 0.07, 0.012], cornerRadius: 0.004, holes: "corners", material: "plastic", origin: [0, 0, 0.006] },
        { kind: "rod", length: 0.075, radius: 0.008, material: "steel", origin: [0, 0, 0.012] },
        { kind: "gripper", fingerLength: 0.045, width: 0.042, opening: 0.026, material: "plastic", origin: [0, 0, 0.087] },
      ],
    },
  ],
  joints: [
    {
      id: "x_axis", name: "X axis", type: "prismatic", parentLinkId: "frame", childLinkId: "x_carriage",
      origin: [0, 0, 0.028], axis: [1, 0, 0], limits: { minMeters: -0.08, maxMeters: 0.08 }, homeMeters: 0,
      damping: 0.08, armature: 0.02, frictionLoss: 0.02, actuator: servoActuator("servo_x", { metersPerDeg: 0.0008 }),
    },
    {
      id: "y_axis", name: "Y axis", type: "prismatic", parentLinkId: "x_carriage", childLinkId: "y_carriage",
      origin: [0, 0, 0.026], axis: [0, 1, 0], limits: { minMeters: -0.055, maxMeters: 0.055 }, homeMeters: 0,
      damping: 0.08, armature: 0.02, frictionLoss: 0.02, actuator: servoActuator("servo_y", { metersPerDeg: 0.0006 }),
    },
    {
      id: "z_axis", name: "Z lift", type: "prismatic", parentLinkId: "y_carriage", childLinkId: "z_tool",
      origin: [0, 0, 0.012], axis: [0, 0, 1], limits: { minMeters: 0, maxMeters: 0.09 }, homeMeters: 0.02,
      damping: 0.08, armature: 0.02, frictionLoss: 0.02, actuator: servoActuator("servo_z", { metersPerDeg: 0.0005, maxTorqueNm: 30 }),
    },
  ],
};

/** Phase 9A proof: SCARA pick-and-place arm (2 revolute + prismatic Z + wrist roll). */
const SCARA_4DOF: RoboticsProject = {
  schemaVersion: ROBOTICS_SCHEMA_VERSION,
  name: "SCARA 4-DOF Desktop Arm",
  links: [
    {
      id: "base", name: "SCARA base", parts: [
        { kind: "plate", size: [0.24, 0.24, 0.012], cornerRadius: 0.008, holes: "grid", material: "plastic", origin: [0, 0, 0.006] },
        { kind: "disc", radius: 0.055, thickness: 0.012, teeth: true, holes: "boltCircle", material: "aluminum", origin: [0, 0, 0.018] },
        { kind: "rod", length: 0.03, radius: 0.03, material: "aluminum", origin: [0, 0, 0.012] },
      ],
    },
    {
      id: "turret", name: "Turret and first arm", parts: [
        { kind: "disc", radius: 0.045, thickness: 0.01, holes: "center", material: "aluminum", origin: [0, 0, 0.005] },
        { kind: "rod", length: 0.035, radius: 0.012, material: "aluminum", origin: [0, 0, 0.01] },
        { kind: "link", length: 0.11, width: 0.044, thickness: 0.02, lighteningHoles: true, material: "aluminum", rotationDeg: [0, 90, 0], origin: [0, 0, 0.05] },
      ],
    },
    {
      id: "forearm", name: "Second arm", parts: [
        { kind: "disc", radius: 0.032, thickness: 0.012, holes: "center", material: "aluminum", origin: [0, 0, 0] },
        { kind: "link", length: 0.09, width: 0.036, thickness: 0.018, lighteningHoles: true, material: "aluminum", rotationDeg: [0, 90, 0], origin: [0, 0, 0.014] },
      ],
    },
    {
      id: "z_carriage", name: "Z quill and wrist flange", parts: [
        // Long quill rod stays engaged inside the forearm link across the full Z travel.
        { kind: "rod", length: 0.09, radius: 0.007, material: "steel", origin: [0, 0, -0.07] },
        { kind: "disc", radius: 0.02, thickness: 0.006, holes: "center", material: "aluminum", origin: [0, 0, -0.053] },
      ],
    },
    {
      id: "tool", name: "Wrist roll tool", parts: [
        { kind: "gripper", fingerLength: 0.045, width: 0.04, opening: 0.024, material: "plastic", rotationDeg: [180, 0, 0] },
      ],
    },
  ],
  joints: [
    {
      id: "waist", name: "Base rotation", type: "revolute", parentLinkId: "base", childLinkId: "turret",
      origin: [0, 0, 0.024], axis: [0, 0, 1], limits: { minDeg: -135, maxDeg: 135 }, homeDeg: 0,
      damping: 0.05, armature: 0.02, frictionLoss: 0.01, actuator: servoActuator("servo_waist"),
    },
    {
      id: "shoulder", name: "Shoulder", type: "revolute", parentLinkId: "turret", childLinkId: "forearm",
      origin: [0.11, 0, 0.05], axis: [0, 0, 1], limits: { minDeg: -110, maxDeg: 110 }, homeDeg: 0,
      damping: 0.05, armature: 0.02, frictionLoss: 0.01, actuator: servoActuator("servo_shoulder"),
    },
    {
      id: "z_axis", name: "Z lift", type: "prismatic", parentLinkId: "forearm", childLinkId: "z_carriage",
      origin: [0.09, 0, 0.014], axis: [0, 0, 1], limits: { minMeters: 0, maxMeters: 0.07 }, homeMeters: 0.03,
      damping: 0.06, armature: 0.01, frictionLoss: 0.01, actuator: servoActuator("servo_z", { direction: 1, offsetDeg: 0, metersPerDeg: 0.0005, maxTorqueNm: 20 }),
    },
    {
      id: "wrist", name: "Wrist roll", type: "revolute", parentLinkId: "z_carriage", childLinkId: "tool",
      origin: [0, 0, -0.056], axis: [0, 0, 1], limits: { minDeg: -180, maxDeg: 180 }, homeDeg: 0,
      damping: 0.02, armature: 0.005, frictionLoss: 0.004, actuator: servoActuator("servo_wrist"),
    },
  ],
};

/** Phase 9A proof: branched tree with two independent arms on one waist. */
const TWIN_ARM_TURRET: RoboticsProject = {
  schemaVersion: ROBOTICS_SCHEMA_VERSION,
  name: "Twin-Arm Turret",
  links: [
    {
      id: "base", name: "Base", parts: [
        { kind: "plate", size: [0.24, 0.2, 0.012], cornerRadius: 0.008, holes: "corners", material: "plastic", origin: [0, 0, 0.006] },
        { kind: "disc", radius: 0.05, thickness: 0.012, teeth: true, holes: "boltCircle", material: "aluminum", origin: [0, 0, 0.018] },
      ],
    },
    {
      id: "turret", name: "Turret crossbar", parts: [
        { kind: "disc", radius: 0.04, thickness: 0.008, holes: "center", material: "aluminum", origin: [0, 0, 0.004] },
        { kind: "plate", size: [0.2, 0.06, 0.024], cornerRadius: 0.006, holes: "corners", material: "aluminum", origin: [0, 0, 0.02] },
      ],
    },
    {
      id: "left_arm", name: "Left arm", parts: [
        { kind: "link", length: 0.13, width: 0.038, thickness: 0.018, lighteningHoles: true, material: "aluminum" },
        { kind: "disc", radius: 0.019, thickness: 0.006, holes: "center", material: "aluminum", origin: [0, 0, 0.133] },
        { kind: "gripper", fingerLength: 0.045, width: 0.04, opening: 0.024, material: "plastic", origin: [0, 0, 0.136] },
      ],
    },
    {
      id: "right_arm", name: "Right arm", parts: [
        { kind: "link", length: 0.13, width: 0.038, thickness: 0.018, lighteningHoles: true, material: "aluminum" },
        { kind: "disc", radius: 0.019, thickness: 0.006, holes: "center", material: "aluminum", origin: [0, 0, 0.133] },
        { kind: "gripper", fingerLength: 0.045, width: 0.04, opening: 0.024, material: "plastic", origin: [0, 0, 0.136] },
      ],
    },
  ],
  joints: [
    {
      id: "waist", name: "Waist", type: "revolute", parentLinkId: "base", childLinkId: "turret",
      origin: [0, 0, 0.024], axis: [0, 0, 1], limits: { minDeg: -90, maxDeg: 90 }, homeDeg: 0,
      damping: 0.04, armature: 0.01, frictionLoss: 0.006, actuator: servoActuator("servo_waist"),
    },
    {
      id: "left_shoulder", name: "Left shoulder", type: "revolute", parentLinkId: "turret", childLinkId: "left_arm",
      origin: [-0.08, 0, 0.02], axis: [0, 1, 0], limits: { minDeg: -45, maxDeg: 85 }, homeDeg: 0,
      damping: 0.03, armature: 0.008, frictionLoss: 0.005, actuator: servoActuator("servo_left"),
    },
    {
      id: "right_shoulder", name: "Right shoulder", type: "revolute", parentLinkId: "turret", childLinkId: "right_arm",
      origin: [0.08, 0, 0.02], axis: [0, 1, 0], limits: { minDeg: -45, maxDeg: 85 }, homeDeg: 0,
      damping: 0.03, armature: 0.008, frictionLoss: 0.005, actuator: servoActuator("servo_right"),
    },
  ],
};

function driveWheelLink(id: string, name: string) {
  return {
    id,
    name,
    parts: [
      { kind: "wheel" as const, radius: 0.035, width: 0.022, tread: "street" as const, hub: "standard" as const, material: "rubber" as const, rotationDeg: [90, 0, 0] as [number, number, number], origin: [0, 0, 0] as [number, number, number] },
    ],
  };
}

function driveWheelJoint(id: string, name: string, parentLinkId: string, childLinkId: string, origin: [number, number, number], componentId: string) {
  return {
    id,
    name,
    type: "continuous" as const,
    parentLinkId,
    childLinkId,
    origin,
    axis: [0, 1, 0] as [number, number, number],
    homeDeg: 0,
    damping: 0.01,
    armature: 0.01,
    frictionLoss: 0.008,
    actuator: {
      componentId,
      drive: "dcMotor" as const,
      direction: 1 as const,
      offsetDeg: 0,
      maxTorqueNm: 0.9,
      maxSpeedDegPerSec: 240,
    },
  };
}

/** Phase 9B proof: 2WD differential-drive rover on a free chassis (2 DC motors). */
const ROVER_2WD: RoboticsProject = {
  schemaVersion: ROBOTICS_SCHEMA_VERSION,
  name: "2WD Differential Rover",
  mobile: true,
  links: [
    {
      id: "chassis",
      name: "Rover chassis",
      parts: [
        { kind: "plate", size: [0.24, 0.20, 0.014], cornerRadius: 0.01, holes: "grid", material: "plastic", origin: [0, 0, 0.042] },
        { kind: "fastener", style: "foot", radius: 0.012, length: 0.008, material: "plastic", origin: [0.10, 0, 0.004] },
        { kind: "fastener", style: "standoff", radius: 0.004, length: 0.027, material: "brass", origin: [0.10, 0, 0.0215] },
        { kind: "plate", size: [0.10, 0.08, 0.008], cornerRadius: 0.004, holes: "corners", material: "aluminum", origin: [0.03, 0, 0.053] },
      ],
    },
    driveWheelLink("left_wheel", "Left drive wheel"),
    driveWheelLink("right_wheel", "Right drive wheel"),
  ],
  joints: [
    driveWheelJoint("left_wheel_joint", "Left wheel", "chassis", "left_wheel", [0, 0.10, 0.035], "left_motor"),
    driveWheelJoint("right_wheel_joint", "Right wheel", "chassis", "right_wheel", [0, -0.10, 0.035], "right_motor"),
  ],
};

/** Phase 9B proof: 4WD skid-steer rover with four independently driven DC motor wheels. */
const ROVER_4WD: RoboticsProject = {
  schemaVersion: ROBOTICS_SCHEMA_VERSION,
  name: "4WD Rover",
  mobile: true,
  links: [
    {
      id: "chassis",
      name: "4WD chassis",
      parts: [
        { kind: "plate", size: [0.28, 0.22, 0.014], cornerRadius: 0.01, holes: "grid", material: "plastic", origin: [0, 0, 0.042] },
        { kind: "plate", size: [0.12, 0.10, 0.008], cornerRadius: 0.004, holes: "corners", material: "aluminum", origin: [0.02, 0, 0.053] },
      ],
    },
    driveWheelLink("front_left_wheel", "Front left wheel"),
    driveWheelLink("front_right_wheel", "Front right wheel"),
    driveWheelLink("rear_left_wheel", "Rear left wheel"),
    driveWheelLink("rear_right_wheel", "Rear right wheel"),
  ],
  joints: [
    driveWheelJoint("front_left_joint", "Front left wheel", "chassis", "front_left_wheel", [0.085, 0.10, 0.035], "front_left_motor"),
    driveWheelJoint("front_right_joint", "Front right wheel", "chassis", "front_right_wheel", [0.085, -0.10, 0.035], "front_right_motor"),
    driveWheelJoint("rear_left_joint", "Rear left wheel", "chassis", "rear_left_wheel", [-0.085, 0.10, 0.035], "rear_left_motor"),
    driveWheelJoint("rear_right_joint", "Rear right wheel", "chassis", "rear_right_wheel", [-0.085, -0.10, 0.035], "rear_right_motor"),
  ],
};

/**
 * Phase 9B proof: prismatic lift carriage with a downward-facing physical
 * gripper (servo-driven sliding jaws) and a free wooden block prop. Closing
 * the jaws pinches the block, lifting the carriage picks it up, and opening
 * the jaws releases it.
 */
const GRIPPER_GRASP_TEST: RoboticsProject = {
  schemaVersion: ROBOTICS_SCHEMA_VERSION,
  name: "Gripper Grasp Test",
  links: [
    {
      id: "base",
      name: "Press frame",
      parts: [
        { kind: "plate", size: [0.20, 0.16, 0.014], cornerRadius: 0.008, holes: "grid", material: "aluminum", origin: [0, 0, 0.007] },
        { kind: "plate", size: [0.04, 0.04, 0.10], cornerRadius: 0.004, holes: "none", material: "aluminum", origin: [-0.075, 0, 0.064] },
        { kind: "plate", size: [0.16, 0.045, 0.016], cornerRadius: 0.004, holes: "none", material: "aluminum", origin: [0, 0, 0.122] },
        { kind: "rail", length: 0.11, width: 0.024, height: 0.012, material: "steel", rotationDeg: [0, 90, 0], origin: [0.005, 0, 0.136] },
        // Vertical guide column rising from the beam; the lift carriage plate
        // overlaps this column at every travel position (no floating carriage).
        { kind: "rail", length: 0.13, width: 0.022, height: 0.022, material: "steel", origin: [0.06, 0, 0.13] },
      ],
    },
    {
      id: "lift_carriage",
      name: "Lift carriage and gripper",
      parts: [
        { kind: "plate", size: [0.09, 0.06, 0.016], cornerRadius: 0.004, holes: "corners", material: "aluminum", origin: [0.035, 0, 0.008] },
        { kind: "plate", size: [0.016, 0.012, 0.092], cornerRadius: 0.002, holes: "none", material: "steel", origin: [0.07, 0, -0.028] },
        {
          kind: "gripper",
          fingerLength: 0.065,
          width: 0.06,
          opening: 0.03,
          material: "plastic",
          origin: [0.07, 0, -0.074],
          rotationDeg: [180, 0, 0],
          actuator: { componentId: "servo_jaws", servoModel: "sg90", closedAngleDeg: 0, openAngleDeg: 180 },
        },
      ],
    },
  ],
  joints: [
    {
      id: "lift",
      name: "Lift axis",
      type: "prismatic",
      parentLinkId: "base",
      childLinkId: "lift_carriage",
      origin: [0.06, 0, 0.142],
      axis: [0, 0, 1],
      limits: { minMeters: 0, maxMeters: 0.10 },
      homeMeters: 0,
      damping: 0.05,
      armature: 0.02,
      frictionLoss: 0.01,
      actuator: {
        componentId: "servo_lift",
        direction: 1,
        offsetDeg: 0,
        metersPerDeg: 0.001,
        offsetMeters: -0.09,
        servoModel: "generic",
        maxTorqueNm: 30,
      },
    },
  ],
  props: [
    {
      id: "block",
      shape: "box",
      size: [0.026, 0.022, 0.03],
      position: [0.13, 0, 0.015],
      massKg: 0.04,
      friction: 0.7,
      material: "plastic",
    },
  ],
};

/**
 * Phase 9B proof: 2WD differential rover chassis carrying a 3-DOF arm with an
 * actuated gripper (two DC motor wheels + waist/shoulder/elbow + gripper servo).
 */
const MOBILE_MANIPULATOR: RoboticsProject = {
  schemaVersion: ROBOTICS_SCHEMA_VERSION,
  name: "Mobile Manipulator",
  mobile: true,
  links: [
    {
      id: "chassis",
      name: "Rover chassis",
      parts: [
        { kind: "plate", size: [0.26, 0.20, 0.014], cornerRadius: 0.01, holes: "grid", material: "plastic", origin: [0, 0, 0.042] },
        { kind: "fastener", style: "foot", radius: 0.012, length: 0.008, material: "rubber", origin: [0.10, 0, 0.004] },
        { kind: "fastener", style: "standoff", radius: 0.004, length: 0.027, material: "brass", origin: [0.10, 0, 0.0215] },
        { kind: "plate", size: [0.14, 0.14, 0.008], cornerRadius: 0.006, holes: "corners", material: "aluminum", origin: [0, 0, 0.053] },
        { kind: "disc", radius: 0.042, thickness: 0.008, holes: "boltCircle", material: "aluminum", origin: [0, 0, 0.061] },
      ],
    },
    driveWheelLink("left_wheel", "Left drive wheel"),
    driveWheelLink("right_wheel", "Right drive wheel"),
    {
      id: "turret",
      name: "Turret and shoulder tower",
      parts: [
        { kind: "disc", radius: 0.036, thickness: 0.01, teeth: true, holes: "boltCircle", material: "aluminum", origin: [0, 0, 0.005] },
        {
          kind: "bracket",
          style: "u",
          width: 0.08,
          height: 0.055,
          depth: 0.055,
          thickness: 0.005,
          material: "aluminum",
          rotationDeg: [0, 0, 90],
          origin: [0, 0, 0.0375],
        },
      ],
    },
    {
      id: "upper_arm",
      name: "Upper arm",
      parts: [
        { kind: "link", length: 0.13, width: 0.044, thickness: 0.018, lighteningHoles: true, material: "aluminum" },
      ],
    },
    {
      id: "forearm",
      name: "Forearm and gripper",
      parts: [
        { kind: "link", length: 0.10, width: 0.036, thickness: 0.016, lighteningHoles: true, material: "aluminum" },
        {
          kind: "gripper",
          fingerLength: 0.05,
          width: 0.052,
          opening: 0.028,
          material: "plastic",
          origin: [0, 0, 0.10],
          actuator: { componentId: "servo_gripper", servoModel: "sg90", closedAngleDeg: 0, openAngleDeg: 180 },
        },
      ],
    },
  ],
  joints: [
    driveWheelJoint("left_wheel_joint", "Left wheel", "chassis", "left_wheel", [-0.05, 0.105, 0.035], "left_motor"),
    driveWheelJoint("right_wheel_joint", "Right wheel", "chassis", "right_wheel", [-0.05, -0.105, 0.035], "right_motor"),
    {
      id: "waist",
      name: "Waist",
      type: "revolute",
      parentLinkId: "chassis",
      childLinkId: "turret",
      origin: [0, 0, 0.065],
      axis: [0, 0, 1],
      limits: { minDeg: -90, maxDeg: 90 },
      homeDeg: 0,
      damping: 0.03,
      armature: 0.005,
      frictionLoss: 0.004,
      actuator: { componentId: "servo_waist", direction: 1, offsetDeg: -90, servoModel: "mg996r" },
    },
    {
      id: "shoulder",
      name: "Shoulder",
      type: "revolute",
      parentLinkId: "turret",
      childLinkId: "upper_arm",
      origin: [0, 0, 0.048],
      axis: [0, 1, 0],
      limits: { minDeg: -100, maxDeg: 100 },
      homeDeg: 0,
      damping: 0.025,
      armature: 0.006,
      frictionLoss: 0.006,
      actuator: { componentId: "servo_shoulder", direction: 1, offsetDeg: -90, servoModel: "mg996r" },
    },
    {
      id: "elbow",
      name: "Elbow",
      type: "revolute",
      parentLinkId: "upper_arm",
      childLinkId: "forearm",
      origin: [0, 0, 0.13],
      axis: [0, 1, 0],
      limits: { minDeg: -10, maxDeg: 130 },
      homeDeg: 70,
      damping: 0.02,
      armature: 0.005,
      frictionLoss: 0.005,
      actuator: { componentId: "servo_elbow", direction: 1, offsetDeg: -20, servoModel: "mg996r" },
    },
  ],
};

/**
 * Phase 9C proof: 4-bar parallelogram arm. Shoulder pitch drives a closed
 * loop (upper arm, horizontal forearm, parallel level rod) through a hinge
 * closure at the forearm tip, so the forearm/tool stays level while the
 * shoulder sweeps. Passive elbow and rod-pivot joints close the loop.
 */
const PARALLELOGRAM_ARM_4DOF: RoboticsProject = {
  schemaVersion: ROBOTICS_SCHEMA_VERSION,
  name: "Parallelogram Arm 4-DOF",
  links: [
    {
      id: "base",
      name: "Pedestal base",
      parts: [
        ...baseDeck(0.22, 0.18, 0.008, 0.026),
        { kind: "disc", radius: 0.045, thickness: 0.01, holes: "boltCircle", material: "aluminum", origin: [0, 0, 0.051] },
      ],
    },
    {
      id: "turret",
      name: "Turret and parallelogram supports",
      parts: [
        { kind: "disc", radius: 0.04, thickness: 0.008, teeth: true, holes: "boltCircle", material: "aluminum", origin: [0, 0, 0.004] },
        { kind: "plate", size: [0.15, 0.06, 0.008], cornerRadius: 0.004, holes: "corners", material: "aluminum", origin: [0.02, 0, 0.012] },
        { kind: "bracket", style: "u", width: 0.07, height: 0.06, depth: 0.05, thickness: 0.005, material: "aluminum", rotationDeg: [0, 0, 90], origin: [0, 0, 0.046] },
        { kind: "plate", size: [0.016, 0.04, 0.043], cornerRadius: 0.002, holes: "none", material: "aluminum", origin: [0.065, 0, 0.0375] },
      ],
    },
    {
      id: "upper_arm",
      name: "Upper arm",
      parts: [
        { kind: "link", length: 0.12, width: 0.036, thickness: 0.016, lighteningHoles: true, material: "aluminum" },
      ],
    },
    {
      id: "forearm",
      name: "Forearm coupler",
      parts: [
        { kind: "link", length: 0.065, width: 0.036, thickness: 0.016, lighteningHoles: true, material: "aluminum", rotationDeg: [0, 90, 0] },
      ],
    },
    {
      id: "level_rod",
      name: "Parallelogram level rod",
      parts: [
        { kind: "link", length: 0.12, width: 0.024, thickness: 0.012, lighteningHoles: false, material: "brass" },
      ],
    },
    {
      id: "tool",
      name: "Wrist roll and gripper",
      parts: [
        { kind: "gripper", fingerLength: 0.05, width: 0.046, opening: 0.026, material: "plastic", rotationDeg: [0, 90, 0], actuator: { componentId: "servo_gripper", servoModel: "sg90", closedAngleDeg: 0, openAngleDeg: 180 } },
      ],
    },
  ],
  joints: [
    {
      id: "waist", name: "Waist", type: "revolute", parentLinkId: "base", childLinkId: "turret",
      origin: [0, 0, 0.056], axis: [0, 0, 1], limits: { minDeg: -90, maxDeg: 90 }, homeDeg: 0,
      damping: 0.03, armature: 0.006, frictionLoss: 0.005,
      actuator: { componentId: "servo_waist", direction: 1, offsetDeg: -90, servoModel: "mg996r" },
    },
    {
      id: "shoulder", name: "Shoulder", type: "revolute", parentLinkId: "turret", childLinkId: "upper_arm",
      origin: [0, 0, 0.059], axis: [0, 1, 0], limits: { minDeg: -70, maxDeg: 70 }, homeDeg: 0,
      damping: 0.03, armature: 0.008, frictionLoss: 0.005,
      actuator: { componentId: "servo_shoulder", direction: 1, offsetDeg: -90, servoModel: "mg996r" },
    },
    {
      id: "elbow", name: "Passive elbow (loop)", type: "revolute", parentLinkId: "upper_arm", childLinkId: "forearm",
      origin: [0, 0, 0.12], axis: [0, 1, 0], limits: { minDeg: -75, maxDeg: 75 }, homeDeg: 0,
      damping: 0.02, armature: 0.006, frictionLoss: 0.004,
    },
    {
      id: "rod_pivot", name: "Passive level rod pivot", type: "revolute", parentLinkId: "turret", childLinkId: "level_rod",
      origin: [0.065, 0, 0.059], axis: [0, 1, 0], limits: { minDeg: -75, maxDeg: 75 }, homeDeg: 0,
      damping: 0.02, armature: 0.006, frictionLoss: 0.004,
    },
    {
      id: "wrist_roll", name: "Wrist roll", type: "revolute", parentLinkId: "forearm", childLinkId: "tool",
      origin: [0.065, 0, 0], axis: [1, 0, 0], limits: { minDeg: -180, maxDeg: 180 }, homeDeg: 0,
      damping: 0.02, armature: 0.004, frictionLoss: 0.004,
      actuator: { componentId: "servo_wrist", direction: 1, offsetDeg: -90, servoModel: "sg90" },
    },
  ],
  constraints: [
    // The level rod tip and the forearm tip share a pin; passive elbow and
    // rod_pivot follow the shoulder angle so the forearm stays horizontal.
    { id: "tip_hinge", type: "hinge", linkA: "level_rod", linkB: "forearm", anchorA: [0, 0, 0.12], anchorB: [0.065, 0, 0], axis: [0, 1, 0] },
  ],
};

/** Build one two-segment headless quadruped leg (hip pitch + knee pitch). */
function quadrupedLeg(tag: string, x: number, y: number) {
  const legLength = 0.085;
  const hipHomeDeg = 35;
  const kneeHomeDeg = -70;
  const upper: RoboticsProject["links"][number] = {
    id: `upper_${tag}`,
    name: `Upper leg ${tag}`,
    parts: [
      { kind: "link", length: legLength, width: 0.022, thickness: 0.016, lighteningHoles: false, material: "aluminum", rotationDeg: [180, 0, 0] },
    ],
  };
  const lower: RoboticsProject["links"][number] = {
    id: `lower_${tag}`,
    name: `Lower leg ${tag}`,
    parts: [
      { kind: "link", length: legLength, width: 0.018, thickness: 0.014, lighteningHoles: false, material: "aluminum", rotationDeg: [180, 0, 0] },
      { kind: "fastener", style: "foot", radius: 0.011, length: 0.01, material: "rubber", origin: [0, 0, -legLength] },
    ],
  };
  const hip: RoboticsProject["joints"][number] = {
    id: `hip_${tag}`,
    name: `Hip ${tag}`,
    type: "revolute",
    parentLinkId: "body",
    childLinkId: `upper_${tag}`,
    origin: [x, y, 0.15],
    axis: [0, 1, 0],
    limits: { minDeg: -70, maxDeg: 70 },
    homeDeg: hipHomeDeg,
    damping: 0.03,
    armature: 0.01,
    frictionLoss: 0.005,
    actuator: { componentId: `servo_hip_${tag}`, direction: 1, offsetDeg: hipHomeDeg - 90, servoModel: "generic" },
  };
  const knee: RoboticsProject["joints"][number] = {
    id: `knee_${tag}`,
    name: `Knee ${tag}`,
    type: "revolute",
    parentLinkId: `upper_${tag}`,
    childLinkId: `lower_${tag}`,
    origin: [0, 0, -legLength],
    axis: [0, 1, 0],
    limits: { minDeg: -130, maxDeg: 5 },
    homeDeg: kneeHomeDeg,
    damping: 0.03,
    armature: 0.008,
    frictionLoss: 0.005,
    actuator: { componentId: `servo_knee_${tag}`, direction: 1, offsetDeg: kneeHomeDeg - 90, servoModel: "generic" },
  };
  return { upper, lower, hip, knee };
}

/**
 * Phase 9C proof: headless 8-DOF quadruped (body + four 2-joint legs), scaled
 * after Spot / Unitree Go2 / ANYmal proportions. No head, neck, or face.
 */
function buildQuadruped(): RoboticsProject {
  const corners: Array<[string, number, number]> = [
    ["front_left", 0.085, 0.055],
    ["front_right", 0.085, -0.055],
    ["rear_left", -0.085, 0.055],
    ["rear_right", -0.085, -0.055],
  ];
  const legs = corners.map(([tag, x, y]) => quadrupedLeg(tag, x, y));
  return {
    schemaVersion: ROBOTICS_SCHEMA_VERSION,
    name: "Headless Quadruped 8-DOF",
    mobile: true,
    links: [
      {
        id: "body",
        name: "Headless quadruped body",
        parts: [
          { kind: "plate", size: [0.26, 0.14, 0.04], cornerRadius: 0.015, holes: "grid", material: "plastic", origin: [0, 0, 0.158] },
          // Flush front sensor plate integrated into the body (no head/neck).
          { kind: "plate", size: [0.10, 0.06, 0.012], cornerRadius: 0.004, holes: "corners", material: "aluminum", origin: [0.06, 0, 0.184] },
        ],
      },
      ...legs.flatMap((leg) => [leg.upper, leg.lower]),
    ],
    joints: legs.flatMap((leg) => [leg.hip, leg.knee]),
  };
}

const QUADRUPED_8DOF: RoboticsProject = buildQuadruped();

/**
 * Lightweight SG90-compatible quadruped used as the torque-safe reference for
 * generated micro quadrupeds. Same 8-DOF headless topology as QUADRUPED_8DOF
 * but scaled down so eight 0.18 Nm SG90 servos can carry its ~0.4 kg mass.
 */
function buildMicroQuadruped(): RoboticsProject {
  const legLength = 0.055;
  const hipHomeDeg = 35;
  const kneeHomeDeg = -70;
  const footRadius = 0.006;
  const hipZ = 2 * legLength * Math.cos((35 * Math.PI) / 180) + footRadius;
  const bodyCenterZ = hipZ + 0.006;
  const sensorHeight = 0.008;
  const sensorTopZ = bodyCenterZ + 0.02 / 2 + sensorHeight / 2;
  const corners: Array<[string, number, number]> = [
    ["front_left", 0.05, 0.032],
    ["front_right", 0.05, -0.032],
    ["rear_left", -0.05, 0.032],
    ["rear_right", -0.05, -0.032],
  ];
  const legs = corners.map(([tag, x, y]) => {
    const upper: RoboticsProject["links"][number] = {
      id: `upper_${tag}`,
      name: `Upper leg ${tag}`,
      parts: [{
        kind: "link",
        length: legLength,
        width: 0.012,
        thickness: 0.008,
        lighteningHoles: false,
        material: "plastic",
        rotationDeg: [180, 0, 0],
      }],
    };
    const lower: RoboticsProject["links"][number] = {
      id: `lower_${tag}`,
      name: `Lower leg ${tag}`,
      parts: [
        {
          kind: "link",
          length: legLength,
          width: 0.010,
          thickness: 0.007,
          lighteningHoles: false,
          material: "plastic",
          rotationDeg: [180, 0, 0],
        },
        {
          kind: "fastener",
          style: "foot",
          radius: footRadius,
          length: 0.006,
          material: "rubber",
          origin: [0, 0, -legLength],
        },
      ],
    };
    const hip: RoboticsProject["joints"][number] = {
      id: `hip_${tag}`,
      name: `Hip ${tag}`,
      type: "revolute",
      parentLinkId: "body",
      childLinkId: `upper_${tag}`,
      origin: [x, y, Number(hipZ.toFixed(4))],
      axis: [0, 1, 0],
      limits: { minDeg: -70, maxDeg: 70 },
      homeDeg: hipHomeDeg,
      actuator: { componentId: `servo_hip_${tag}`, direction: 1, offsetDeg: hipHomeDeg - 90, servoModel: "sg90" },
    };
    const knee: RoboticsProject["joints"][number] = {
      id: `knee_${tag}`,
      name: `Knee ${tag}`,
      type: "revolute",
      parentLinkId: `upper_${tag}`,
      childLinkId: `lower_${tag}`,
      origin: [0, 0, -legLength],
      axis: [0, 1, 0],
      limits: { minDeg: -130, maxDeg: 5 },
      homeDeg: kneeHomeDeg,
      actuator: { componentId: `servo_knee_${tag}`, direction: 1, offsetDeg: kneeHomeDeg - 90, servoModel: "sg90" },
    };
    return { upper, lower, hip, knee };
  });
  return {
    schemaVersion: ROBOTICS_SCHEMA_VERSION,
    name: "Micro Quadruped 8-DOF (SG90)",
    mobile: true,
    links: [
      {
        id: "body",
        name: "Micro quadruped body",
        parts: [
          {
            kind: "plate",
            size: [0.14, 0.08, 0.02],
            cornerRadius: 0.012,
            holes: "corners",
            material: "plastic",
            origin: [0, 0, Number(bodyCenterZ.toFixed(4))],
          },
          {
            kind: "plate",
            size: [0.05, 0.03, sensorHeight],
            cornerRadius: 0.003,
            holes: "none",
            material: "aluminum",
            origin: [0.035, 0, Number(sensorTopZ.toFixed(4))],
          },
        ],
      },
      ...legs.flatMap((leg) => [leg.upper, leg.lower]),
    ],
    joints: legs.flatMap((leg) => [leg.hip, leg.knee]),
  };
}

const QUADRUPED_MICRO_8DOF: RoboticsProject = buildMicroQuadruped();

/**
 * Phase 9C proof fixture: three-finger articulated hand (three fingers at
 * 120 degrees, each with proximal and distal hinge joints) on a vertical
 * test-stand lift, grasping a rubber ball prop.
 * References: BarrettHand BH8-280 (three fingers at 120 degrees with two
 * phalanges per finger) and Robotiq 3-Finger Adaptive Robot Gripper
 * (three-finger, two-link underactuated grasp geometry). The hand itself has
 * no wrist/arm-mounted head or camera pod; the prismatic lift is only the
 * verification stand that lets the grasp be lifted and released.
 */
function buildThreeFingerHand(): RoboticsProject {
  const fingerTags = ["finger_a", "finger_b", "finger_c"] as const;
  const fingerAnglesDeg = [90, 210, 330] as const;
  const baseRadius = 0.048;
  const proximalLength = 0.030;
  const distalLength = 0.026;
  const palmCenterX = 0.07;
  const palmCenterZ = -0.07;
  const palmThickness = 0.012;
  const jointZ = palmCenterZ - palmThickness / 2;
  const links: RoboticsProject["links"] = [
    {
      id: "base",
      name: "Hand test stand",
      parts: [
        { kind: "plate", size: [0.20, 0.16, 0.014], cornerRadius: 0.008, holes: "grid", material: "aluminum", origin: [0, 0, 0.007] },
        { kind: "plate", size: [0.04, 0.04, 0.10], cornerRadius: 0.004, holes: "none", material: "aluminum", origin: [-0.075, 0, 0.064] },
        { kind: "plate", size: [0.16, 0.045, 0.016], cornerRadius: 0.004, holes: "none", material: "aluminum", origin: [0, 0, 0.122] },
        { kind: "rail", length: 0.11, width: 0.024, height: 0.012, material: "steel", rotationDeg: [0, 90, 0], origin: [0.005, 0, 0.136] },
        { kind: "rail", length: 0.13, width: 0.022, height: 0.022, material: "steel", origin: [0.06, 0, 0.13] },
      ],
    },
    {
      id: "lift_carriage",
      name: "Lift carriage and palm",
      parts: [
        { kind: "plate", size: [0.09, 0.06, 0.016], cornerRadius: 0.004, holes: "corners", material: "aluminum", origin: [0.035, 0, 0.008] },
        { kind: "plate", size: [0.016, 0.012, 0.10], cornerRadius: 0.002, holes: "none", material: "steel", origin: [0.07, 0, -0.04] },
        { kind: "plate", size: [0.12, 0.12, palmThickness], cornerRadius: 0.012, holes: "corners", material: "aluminum", origin: [palmCenterX, 0, palmCenterZ] },
        { kind: "disc", radius: 0.024, thickness: 0.008, holes: "center", material: "plastic", origin: [palmCenterX, 0, palmCenterZ - palmThickness / 2 - 0.004] },
      ],
    },
  ];
  const joints: RoboticsProject["joints"] = [
    {
      id: "lift",
      name: "Grasp lift axis",
      type: "prismatic",
      parentLinkId: "base",
      childLinkId: "lift_carriage",
      origin: [0.06, 0, 0.142],
      axis: [0, 0, 1],
      limits: { minMeters: 0, maxMeters: 0.10 },
      homeMeters: 0,
      damping: 0.05,
      armature: 0.02,
      frictionLoss: 0.01,
      actuator: {
        componentId: "servo_lift",
        direction: 1,
        offsetDeg: 0,
        metersPerDeg: 0.001,
        offsetMeters: -0.09,
        servoModel: "generic",
        maxTorqueNm: 30,
      },
    },
  ];
  fingerTags.forEach((tag, fingerIndex) => {
    const angleRad = (fingerAnglesDeg[fingerIndex]! * Math.PI) / 180;
    const radial = [Math.cos(angleRad), Math.sin(angleRad), 0] as [number, number, number];
    const tangent = [-Math.sin(angleRad), Math.cos(angleRad), 0] as [number, number, number];
    const baseOrigin: [number, number, number] = [
      Number((palmCenterX + baseRadius * radial[0]).toFixed(9)),
      Number((baseRadius * radial[1]).toFixed(9)),
      Number(jointZ.toFixed(9)),
    ];
    const axis: [number, number, number] = [
      Number(tangent[0].toFixed(9)),
      Number(tangent[1].toFixed(9)),
      0,
    ];
    links.push(
      {
        id: `${tag}_proximal`,
        name: `${tag} proximal phalanx`,
        parts: [
          { kind: "link", length: proximalLength, width: 0.011, thickness: 0.011, lighteningHoles: false, material: "aluminum", rotationDeg: [180, 0, 0] },
        ],
      },
      {
        id: `${tag}_distal`,
        name: `${tag} distal phalanx`,
        parts: [
          { kind: "link", length: distalLength, width: 0.010, thickness: 0.010, lighteningHoles: false, material: "aluminum", rotationDeg: [180, 0, 0] },
          { kind: "fastener", style: "foot", radius: 0.007, length: 0.008, material: "rubber", origin: [0, 0, -distalLength] },
        ],
      },
    );
    const proximalJointId = `${tag}_base`;
    const distalJointId = `${tag}_tip`;
    joints.push(
      {
        id: proximalJointId,
        name: `${tag} base joint`,
        type: "revolute",
        parentLinkId: "lift_carriage",
        childLinkId: `${tag}_proximal`,
        origin: baseOrigin,
        axis,
        limits: { minDeg: 0, maxDeg: 15 },
        homeDeg: 0,
        damping: 0.015,
        armature: 0.004,
        frictionLoss: 0.003,
        actuator: servoActuator(`servo_${proximalJointId}`, { servoModel: "mg996r", offsetDeg: -90 }),
      },
      {
        id: distalJointId,
        name: `${tag} distal joint`,
        type: "revolute",
        parentLinkId: `${tag}_proximal`,
        childLinkId: `${tag}_distal`,
        origin: [0, 0, -proximalLength],
        axis,
        limits: { minDeg: 0, maxDeg: 25 },
        homeDeg: 0,
        damping: 0.012,
        armature: 0.003,
        frictionLoss: 0.002,
        actuator: servoActuator(`servo_${distalJointId}`, { servoModel: "mg996r", offsetDeg: -90 }),
      },
    );
  });
  return {
    schemaVersion: ROBOTICS_SCHEMA_VERSION,
    name: "3-Finger Articulated Hand",
    links,
    joints,
    props: [
      {
        id: "grasp_ball",
        shape: "sphere",
        radius: 0.022,
        position: [0.13, 0, 0.022],
        massKg: 0.03,
        friction: 0.9,
        material: "rubber",
      },
    ],
  };
}

const ROBOT_HAND_3FINGER: RoboticsProject = buildThreeFingerHand();

/**
 * Phase 9C stretch fixture: headless 12-DOF hexapod (six 2-joint legs around a
 * rigid body). Proportions follow RHex / Genghis / PhantomX-class hexapods:
 * three leg pairs along a low wide chassis, two-segment legs, no head/neck.
 * Static body with fixed root; legs step in a stable six-leg gait.
 */
function buildHexapod(): RoboticsProject {
  const legs: Array<[string, number, number]> = [
    ["front_left", 0.115, 0.075],
    ["front_right", 0.115, -0.075],
    ["mid_left", 0.0, 0.085],
    ["mid_right", 0.0, -0.085],
    ["rear_left", -0.115, 0.075],
    ["rear_right", -0.115, -0.075],
  ];
  const built = legs.map(([tag, x, y]) => quadrupedLeg(tag, x, y));
  return {
    schemaVersion: ROBOTICS_SCHEMA_VERSION,
    name: "Headless Hexapod 12-DOF",
    mobile: true,
    links: [
      {
        id: "body",
        name: "Headless hexapod body",
        parts: [
          { kind: "plate", size: [0.30, 0.19, 0.04], cornerRadius: 0.015, holes: "grid", material: "plastic", origin: [0, 0, 0.158] },
          { kind: "plate", size: [0.12, 0.08, 0.012], cornerRadius: 0.004, holes: "corners", material: "aluminum", origin: [0.04, 0, 0.184] },
        ],
      },
      ...built.flatMap((leg) => [leg.upper, leg.lower]),
    ],
    joints: built.flatMap((leg) => [leg.hip, leg.knee]),
  };
}

const HEXAPOD_12DOF: RoboticsProject = buildHexapod();

/** Euler XYZ rotation mapping local +Z onto the given vector (x/yaw, y/pitch, z/roll=0). */
function alignZRotation(vector: Vec3): Vec3 {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  if (!(length > 1e-12)) return [0, 0, 0];
  const uz = Math.max(-1, Math.min(1, vector[2] / length));
  const pitch = (Math.acos(uz) * 180) / Math.PI;
  const yaw = Math.abs(vector[0]) < 1e-12 && Math.abs(vector[1]) < 1e-12 ? 0 : (Math.atan2(vector[1], vector[0]) * 180) / Math.PI;
  return [0, Number(pitch.toFixed(6)), Number(yaw.toFixed(6))];
}

/**
 * Phase 9C stretch fixture: linear-drive Delta 3-DOF parallel robot.
 * References: Clavel Delta parallel robot (three arms at 120 degrees around a
 * common moving platform) and linear-drive Delta variants that replace the
 * rotating upper arms with three radial linear carriages. Three active radial
 * prismatic carriages drive three passive rods (two-axis universal gimbals)
 * whose tips close on the moving platform through ball constraints. The
 * platform has a passive X/Y/Z translational suspension so it keeps fixed
 * orientation while the three carriages move it in X/Y/Z.
 */
const DELTA_3DOF: RoboticsProject = (() => {
  const tags = ["a", "b", "c"] as const;
  const anglesDeg = [0, 120, 240] as const;
  const carriageRadius = 0.12;
  const platformAnchorRadius = 0.09;
  const carriageZ = 0.252;
  const platformAnchorZ = 0.12;
  const suspensionZ = 0.25;
  const dropZ = platformAnchorZ - carriageZ;
  const rodLength = Math.hypot(carriageRadius - platformAnchorRadius, dropZ);
  const links: RoboticsProject["links"] = [
    {
      id: "base",
      name: "Delta overhead frame",
      parts: [
        { kind: "plate", size: [0.44, 0.44, 0.014], cornerRadius: 0.012, holes: "corners", material: "plastic", origin: [0, 0, 0.007] },
        ...[[-0.195, -0.195], [-0.195, 0.195], [0.195, -0.195], [0.195, 0.195]].map(([x, y]): RobotPart => ({
          kind: "plate", size: [0.03, 0.03, 0.27], cornerRadius: 0.004, holes: "none", material: "aluminum", origin: [x, y, 0.149],
        })),
        { kind: "plate", size: [0.44, 0.44, 0.016], cornerRadius: 0.012, holes: "grid", material: "aluminum", origin: [0, 0, 0.278] },
      ],
    },
    {
      id: "stage_x",
      name: "Platform X slide",
      parts: [{ kind: "disc", radius: 0.016, thickness: 0.012, holes: "center", material: "steel", origin: [0, 0, 0] }],
    },
    {
      id: "stage_y",
      name: "Platform Y slide",
      parts: [{ kind: "disc", radius: 0.014, thickness: 0.010, holes: "center", material: "steel", origin: [0, 0, 0] }],
    },
    {
      id: "platform",
      name: "Moving delta platform",
      parts: [
        {
          kind: "disc", radius: 0.125, thickness: 0.012, holes: "boltCircle", material: "plastic",
          origin: [0, 0, platformAnchorZ - 0.006 - suspensionZ],
        },
      ],
    },
  ];
  const joints: RoboticsProject["joints"] = [
    {
      id: "platform_x", name: "Platform X (passive)", type: "prismatic", parentLinkId: "base", childLinkId: "stage_x",
      origin: [0, 0, suspensionZ], axis: [1, 0, 0], limits: { minMeters: -0.04, maxMeters: 0.04 }, homeMeters: 0,
      damping: 0.06, armature: 0.01, frictionLoss: 0.005,
    },
    {
      id: "platform_y", name: "Platform Y (passive)", type: "prismatic", parentLinkId: "stage_x", childLinkId: "stage_y",
      origin: [0, 0, 0], axis: [0, 1, 0], limits: { minMeters: -0.04, maxMeters: 0.04 }, homeMeters: 0,
      damping: 0.06, armature: 0.01, frictionLoss: 0.005,
    },
    {
      id: "platform_z", name: "Platform Z (passive)", type: "prismatic", parentLinkId: "stage_y", childLinkId: "platform",
      origin: [0, 0, 0], axis: [0, 0, 1], limits: { minMeters: -0.04, maxMeters: 0.04 }, homeMeters: 0,
      damping: 0.06, armature: 0.01, frictionLoss: 0.005,
    },
  ];
  const constraints: NonNullable<RoboticsProject["constraints"]> = [];
  tags.forEach((tag, index) => {
    const angleDeg = anglesDeg[index]!;
    const rad = (angleDeg * Math.PI) / 180;
    const radial: Vec3 = [Math.cos(rad), Math.sin(rad), 0];
    const tangent: Vec3 = [-Math.sin(rad), Math.cos(rad), 0];
    const rodVector: Vec3 = [
      Number(((platformAnchorRadius - carriageRadius) * radial[0]).toFixed(9)),
      Number(((platformAnchorRadius - carriageRadius) * radial[1]).toFixed(9)),
      dropZ,
    ];
    const rodAxis2: Vec3 = [
      Number(((-dropZ * radial[0]) / rodLength).toFixed(9)),
      Number(((-dropZ * radial[1]) / rodLength).toFixed(9)),
      Number((((carriageRadius - platformAnchorRadius)) / rodLength).toFixed(9)),
    ];
    const carriageLinkId = `carriage_${tag}`;
    const gimbalLinkId = `gimbal_${tag}`;
    const rodLinkId = `rod_${tag}`;
    links.push(
      {
        id: carriageLinkId,
        name: `Radial carriage ${tag}`,
        parts: [{
          kind: "plate", size: [0.052, 0.038, 0.016], cornerRadius: 0.004, holes: "none", material: "steel",
          rotationDeg: [0, 0, angleDeg], origin: [0, 0, 0],
        }],
      },
      {
        id: gimbalLinkId,
        name: `Rod gimbal ${tag}`,
        parts: [{ kind: "disc", radius: 0.014, thickness: 0.014, holes: "center", material: "brass", origin: [0, 0, 0] }],
      },
      {
        id: rodLinkId,
        name: `Delta rod ${tag}`,
        parts: [{
          kind: "rod", length: Number(rodLength.toFixed(9)), radius: 0.006, material: "steel",
          rotationDeg: alignZRotation(rodVector), origin: [0, 0, 0],
        }],
      },
    );
    joints.push(
      {
        id: `carriage_${tag}`, name: `Radial carriage ${tag}`, type: "prismatic", parentLinkId: "base", childLinkId: carriageLinkId,
        origin: [carriageRadius * radial[0], carriageRadius * radial[1], carriageZ],
        axis: radial,
        limits: { minMeters: 0, maxMeters: 0.05 },
        homeMeters: 0,
        damping: 0.04, armature: 0.02, frictionLoss: 0.01,
        actuator: {
          componentId: `servo_carriage_${tag}`, direction: 1, offsetDeg: 0,
          metersPerDeg: 0.001, offsetMeters: -0.09, servoModel: "generic", maxTorqueNm: 100,
        },
      },
      {
        id: `gimbal_${tag}_a`, name: `Rod gimbal ${tag} A`, type: "revolute",
        parentLinkId: carriageLinkId, childLinkId: gimbalLinkId, origin: [0, 0, 0], axis: tangent,
        limits: { minDeg: -45, maxDeg: 45 }, homeDeg: 0, damping: 0.02, armature: 0.004, frictionLoss: 0.002,
      },
      {
        id: `gimbal_${tag}_b`, name: `Rod gimbal ${tag} B`, type: "revolute",
        parentLinkId: gimbalLinkId, childLinkId: rodLinkId, origin: [0, 0, 0], axis: rodAxis2,
        limits: { minDeg: -45, maxDeg: 45 }, homeDeg: 0, damping: 0.02, armature: 0.004, frictionLoss: 0.002,
      },
    );
    constraints.push({
      id: `rod_${tag}_closure`, type: "ball", linkA: rodLinkId, linkB: "platform",
      anchorA: rodVector,
      anchorB: [
        Number((platformAnchorRadius * radial[0]).toFixed(9)),
        Number((platformAnchorRadius * radial[1]).toFixed(9)),
        platformAnchorZ - suspensionZ,
      ],
    });
  });
  return {
    schemaVersion: ROBOTICS_SCHEMA_VERSION,
    name: "Delta 3-DOF Parallel Robot",
    links,
    joints,
    constraints,
  };
})();

const STEWART_BASE_RADIUS_M = 0.18;
const STEWART_PLATFORM_RADIUS_M = 0.16;
const STEWART_BASE_Z_M = 0.058;
const STEWART_PLATFORM_Z_M = 0.198;
const STEWART_BASE_ANGLES_DEG = [-30, 30, 90, 150, 210, 270] as const;
const STEWART_PLATFORM_ANGLES_DEG = [90, 30, 210, 150, 330, 270] as const;
const STEWART_CENTER: Vec3 = [0, 0, STEWART_PLATFORM_Z_M];

/**
 * Solve the six linear leg actuator targets (meters of extension from home)
 * for a Stewart platform center offset and XYZ tilt (degrees).
 */
export function stewartLegTargets(offset: Vec3 = [0, 0, 0], rotationDeg: Vec3 = [0, 0, 0]): Record<string, number> {
  const [rx, ry, rz] = rotationDeg.map((value) => (value * Math.PI) / 180) as [number, number, number];
  const cosX = Math.cos(rx), sinX = Math.sin(rx);
  const cosY = Math.cos(ry), sinY = Math.sin(ry);
  const cosZ = Math.cos(rz), sinZ = Math.sin(rz);
  const rotate = (v: Vec3): Vec3 => {
    const x1 = v[0];
    const y1 = v[1] * cosX - v[2] * sinX;
    const z1 = v[1] * sinX + v[2] * cosX;
    const x2 = x1 * cosY + z1 * sinY;
    const z2 = -x1 * sinY + z1 * cosY;
    return [x2 * cosZ - y1 * sinZ, x2 * sinZ + y1 * cosZ, z2];
  };
  const targets: Record<string, number> = {};
  STEWART_BASE_ANGLES_DEG.forEach((angleDeg, index) => {
    const baseAngle = (angleDeg * Math.PI) / 180;
    const platformAngle = (STEWART_PLATFORM_ANGLES_DEG[index]! * Math.PI) / 180;
    const base: Vec3 = [
      STEWART_BASE_RADIUS_M * Math.cos(baseAngle),
      STEWART_BASE_RADIUS_M * Math.sin(baseAngle),
      STEWART_BASE_Z_M,
    ];
    const platformHome: Vec3 = [
      STEWART_PLATFORM_RADIUS_M * Math.cos(platformAngle),
      STEWART_PLATFORM_RADIUS_M * Math.sin(platformAngle),
      STEWART_PLATFORM_Z_M,
    ];
    const homeLength = Math.hypot(
      platformHome[0] - base[0],
      platformHome[1] - base[1],
      platformHome[2] - base[2],
    );
    const relative = rotate([
      platformHome[0] - STEWART_CENTER[0],
      platformHome[1] - STEWART_CENTER[1],
      platformHome[2] - STEWART_CENTER[2],
    ]);
    const platformPoint: Vec3 = [
      STEWART_CENTER[0] + offset[0] + relative[0],
      STEWART_CENTER[1] + offset[1] + relative[1],
      STEWART_CENTER[2] + offset[2] + relative[2],
    ];
    targets[`leg_${index + 1}_slide`] = Number((Math.hypot(
      platformPoint[0] - base[0],
      platformPoint[1] - base[1],
      platformPoint[2] - base[2],
    ) - homeLength).toFixed(9));
  });
  return targets;
}

/**
 * Phase 9C stretch fixture: 6-DOF Stewart platform with six linear legs.
 * References: Stewart-Gough platform (hexapod motion platform with six
 * extensible legs between fixed base and moving platform). Six servos drive
 * the prismatic leg pistons; each leg has passive yaw/pitch gimbals at the
 * base and its piston tip closes on the moving platform through a ball
 * constraint (leg 1 carries the platform's passive roll/pitch/yaw gimbals).
 * Driving the six linear legs together moves/tilts the platform in 6 DOF.
 *
 * Passive gimbal home angles are 0 and each leg's nominal length lives in the
 * piston's static joint offset, so the MuJoCo zero-joint reference pose equals
 * the home pose and closure anchors resolve exactly. Slide coordinates are
 * extensions relative to home (homeMeters 0, +/-35 mm travel).
 */
const STEWART_6DOF: RoboticsProject = (() => {
  const legTags = ["leg_1", "leg_2", "leg_3", "leg_4", "leg_5", "leg_6"] as const;
  const platformOriginAngle = (STEWART_PLATFORM_ANGLES_DEG[0] * Math.PI) / 180;
  const platformOrigin: Vec3 = [
    STEWART_PLATFORM_RADIUS_M * Math.cos(platformOriginAngle),
    STEWART_PLATFORM_RADIUS_M * Math.sin(platformOriginAngle),
    STEWART_PLATFORM_Z_M,
  ];
  const links: RoboticsProject["links"] = [
    {
      id: "base",
      name: "Stewart base frame",
      parts: [
        { kind: "plate", size: [0.44, 0.44, 0.04], cornerRadius: 0.02, holes: "grid", material: "plastic", origin: [0, 0, 0.02] },
        ...STEWART_BASE_ANGLES_DEG.map((angleDeg): RobotPart => {
          const rad = (angleDeg * Math.PI) / 180;
          return {
            kind: "disc", radius: 0.02, thickness: 0.01, holes: "center", material: "steel",
            origin: [STEWART_BASE_RADIUS_M * Math.cos(rad), STEWART_BASE_RADIUS_M * Math.sin(rad), 0.045],
          };
        }),
      ],
    },
    {
      id: "leg_1_gimbal_x",
      name: "Platform roll gimbal",
      parts: [{ kind: "disc", radius: 0.014, thickness: 0.010, holes: "center", material: "aluminum", origin: [0, 0, 0] }],
    },
    {
      id: "leg_1_gimbal_y",
      name: "Platform pitch gimbal",
      parts: [{ kind: "disc", radius: 0.013, thickness: 0.008, holes: "center", material: "aluminum", origin: [0, 0, 0] }],
    },
    {
      id: "platform",
      name: "Stewart moving platform",
      parts: [
        {
          kind: "plate", size: [0.34, 0.34, 0.006], cornerRadius: 0.02, holes: "grid", material: "plastic",
          origin: [-platformOrigin[0], -platformOrigin[1], 0.003],
        },
        {
          kind: "disc", radius: 0.018, thickness: 0.004, holes: "center", material: "brass",
          origin: [-platformOrigin[0], -platformOrigin[1], 0.008],
        },
      ],
    },
  ];
  const joints: RoboticsProject["joints"] = [
    {
      id: "platform_roll", name: "Platform roll (passive)", type: "revolute",
      parentLinkId: "leg_1_piston", childLinkId: "leg_1_gimbal_x", origin: [0, 0, 0], axis: [1, 0, 0],
      limits: { minDeg: -25, maxDeg: 25 }, homeDeg: 0, damping: 0.03, armature: 0.006, frictionLoss: 0.004,
    },
    {
      id: "platform_pitch", name: "Platform pitch (passive)", type: "revolute",
      parentLinkId: "leg_1_gimbal_x", childLinkId: "leg_1_gimbal_y", origin: [0, 0, 0], axis: [0, 1, 0],
      limits: { minDeg: -25, maxDeg: 25 }, homeDeg: 0, damping: 0.03, armature: 0.006, frictionLoss: 0.004,
    },
    {
      id: "platform_yaw", name: "Platform yaw (passive)", type: "revolute",
      parentLinkId: "leg_1_gimbal_y", childLinkId: "platform", origin: [0, 0, 0], axis: [0, 0, 1],
      limits: { minDeg: -25, maxDeg: 25 }, homeDeg: 0, damping: 0.03, armature: 0.006, frictionLoss: 0.004,
    },
  ];
  const constraints: NonNullable<RoboticsProject["constraints"]> = [];
  legTags.forEach((tag, index) => {
    const baseAngle = (STEWART_BASE_ANGLES_DEG[index]! * Math.PI) / 180;
    const platformAngle = (STEWART_PLATFORM_ANGLES_DEG[index]! * Math.PI) / 180;
    const base: Vec3 = [
      STEWART_BASE_RADIUS_M * Math.cos(baseAngle),
      STEWART_BASE_RADIUS_M * Math.sin(baseAngle),
      STEWART_BASE_Z_M,
    ];
    const platformPoint: Vec3 = [
      STEWART_PLATFORM_RADIUS_M * Math.cos(platformAngle),
      STEWART_PLATFORM_RADIUS_M * Math.sin(platformAngle),
      STEWART_PLATFORM_Z_M,
    ];
    const offset: Vec3 = [
      platformPoint[0] - base[0],
      platformPoint[1] - base[1],
      platformPoint[2] - base[2],
    ];
    const length = Math.hypot(offset[0], offset[1], offset[2]);
    const unit: Vec3 = [
      Number((offset[0] / length).toFixed(9)),
      Number((offset[1] / length).toFixed(9)),
      Number((offset[2] / length).toFixed(9)),
    ];
    const yawLinkId = `${tag}_yaw_link`;
    const pitchLinkId = `${tag}_pitch_link`;
    const pistonLinkId = `${tag}_piston`;
    links.push(
      {
        id: yawLinkId,
        name: `${tag} yaw gimbal`,
        parts: [{ kind: "disc", radius: 0.015, thickness: 0.010, holes: "center", material: "plastic", origin: [0, 0, 0] }],
      },
      {
        id: pitchLinkId,
        name: `${tag} pitch gimbal and barrel`,
        parts: [
          { kind: "disc", radius: 0.012, thickness: 0.012, holes: "center", material: "plastic", origin: [0, 0, 0.006] },
          { kind: "rod", length: Number((length * 0.6).toFixed(9)), radius: 0.008, material: "plastic", rotationDeg: alignZRotation(unit), origin: [0, 0, 0] },
        ],
      },
      {
        id: pistonLinkId,
        name: `${tag} linear piston`,
        parts: [{
          kind: "rod", length: Number((length - 0.07).toFixed(9)), radius: 0.005, material: "aluminum",
          rotationDeg: alignZRotation([-unit[0], -unit[1], -unit[2]]), origin: [0, 0, 0],
        }],
      },
    );
    joints.push(
      {
        id: `${tag}_yaw`, name: `${tag} base yaw (passive)`, type: "revolute",
        parentLinkId: "base", childLinkId: yawLinkId, origin: base, axis: [0, 0, 1],
        limits: { minDeg: -45, maxDeg: 45 },
        homeDeg: 0,
        damping: 0.03, armature: 0.006, frictionLoss: 0.004,
      },
      {
        id: `${tag}_pitch`, name: `${tag} base pitch (passive)`, type: "revolute",
        parentLinkId: yawLinkId, childLinkId: pitchLinkId, origin: [0, 0, 0], axis: [0, 1, 0],
        limits: { minDeg: -45, maxDeg: 45 },
        homeDeg: 0,
        damping: 0.03, armature: 0.006, frictionLoss: 0.004,
      },
      {
        id: `${tag}_slide`, name: `${tag} linear actuator`, type: "prismatic",
        parentLinkId: pitchLinkId, childLinkId: pistonLinkId,
        origin: [
          Number((platformPoint[0] - base[0]).toFixed(9)),
          Number((platformPoint[1] - base[1]).toFixed(9)),
          Number((platformPoint[2] - base[2]).toFixed(9)),
        ],
        axis: unit,
        limits: { minMeters: -0.035, maxMeters: 0.035 },
        homeMeters: 0,
        damping: 0.08, armature: 0.02, frictionLoss: 0.01,
        actuator: {
          componentId: `servo_${tag}`, direction: 1, offsetDeg: 0,
          metersPerDeg: 0.001, offsetMeters: -0.09,
          servoModel: "generic", maxTorqueNm: 80,
        },
      },
    );
    if (index > 0) {
      constraints.push({
        id: `${tag}_closure`, type: "ball", linkA: pistonLinkId, linkB: "platform",
        anchorA: [0, 0, 0],
        anchorB: [
          Number((platformPoint[0] - platformOrigin[0]).toFixed(9)),
          Number((platformPoint[1] - platformOrigin[1]).toFixed(9)),
          Number((platformPoint[2] - platformOrigin[2]).toFixed(9)),
        ],
      });
    }
  });
  return {
    schemaVersion: ROBOTICS_SCHEMA_VERSION,
    name: "Stewart 6-DOF Hexapod Platform",
    links,
    joints,
    constraints,
  };
})();

function objBox(min: [number, number, number], max: [number, number, number], start: number): string {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const vertices = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const faces = [[1, 2, 3, 4], [5, 8, 7, 6], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 8, 4], [4, 8, 5, 1]];
  return `${vertices.map((v) => `v ${v.join(" ")}`).join("\n")}\n${faces.map((f) => `f ${f.map((i) => i + start).join(" ")}`).join("\n")}\n`;
}

/** Phase 9D proof: imported OBJ L-bracket on a grounded link via the mesh asset store. */
const IMPORTED_MESH_BRACKET: RoboticsProject = (() => {
  const obj = objBox([-0.03, -0.02, 0], [0.03, 0.02, 0.008], 0) + objBox([-0.03, -0.02, 0.008], [-0.012, 0.02, 0.045], 8);
  const built = buildMeshSampleProject("bracket.obj", new TextEncoder().encode(obj));
  return { ...built.robot, name: "Imported Mesh Bracket" };
})();

export const PHASE9_FIXTURES: readonly RoboticsProject[] = [
  CARTESIAN_3DOF,
  SCARA_4DOF,
  TWIN_ARM_TURRET,
];

export const PHASE9C_FIXTURES: readonly RoboticsProject[] = [
  PARALLELOGRAM_ARM_4DOF,
  QUADRUPED_8DOF,
  ROBOT_HAND_3FINGER,
  DELTA_3DOF,
  HEXAPOD_12DOF,
  STEWART_6DOF,
];

/**
 * Phase 9D proof scene: two 3-DOF arms mounted facing each other across a
 * shared workbench shelf, with a free target block prop on the floor.
 */
const TWO_ARM_WORKCELL_SCENE: import("./scene.ts").RoboticsScene = {
  schemaVersion: 1,
  name: "Two-Arm Workcell",
  robots: [
    { id: "robot_left", name: "Left arm", robot: structuredClone(ARM_3DOF), position: [-0.27, 0, 0], rotationDeg: [0, 0, 0] },
    { id: "robot_right", name: "Right arm", robot: structuredClone(ARM_3DOF), position: [0.27, 0, 0], rotationDeg: [0, 0, 180] },
  ],
  props: [
    { id: "target_block", shape: "box", size: [0.04, 0.04, 0.04], position: [0, 0, 0.02], massKg: 0.05, friction: 0.7, material: "plastic" },
    { id: "workbench", shape: "box", size: [0.56, 0.10, 0.05], position: [0, 0.17, 0.025], fixed: true, material: "aluminum" },
  ],
};

export const PHASE9B_FIXTURES: readonly RoboticsProject[] = [
  ROVER_2WD,
  ROVER_4WD,
  GRIPPER_GRASP_TEST,
  MOBILE_MANIPULATOR,
];

export const VALID_ROBOT_FIXTURES: readonly RoboticsProject[] = [
  PAN_TILT_2DOF,
  ARM_3DOF,
  ARM_4DOF_GRIPPER,
  ARM_6DOF,
];

export function cloneRobotFixture(fixture: RoboticsProject): RoboticsProject {
  return structuredClone(fixture);
}

export {
  PAN_TILT_2DOF,
  ARM_3DOF,
  ARM_4DOF_GRIPPER,
  ARM_6DOF,
  CARTESIAN_3DOF,
  SCARA_4DOF,
  TWIN_ARM_TURRET,
  ROVER_2WD,
  ROVER_4WD,
  GRIPPER_GRASP_TEST,
  MOBILE_MANIPULATOR,
  PARALLELOGRAM_ARM_4DOF,
  QUADRUPED_8DOF,
  QUADRUPED_MICRO_8DOF,
  ROBOT_HAND_3FINGER,
  DELTA_3DOF,
  HEXAPOD_12DOF,
  STEWART_6DOF,
  IMPORTED_MESH_BRACKET,
  TWO_ARM_WORKCELL_SCENE,
};
