import { buildMeshSampleProject } from "./mesh.ts";
import {
  ROBOTICS_SCHEMA_VERSION,
  type RoboticsProject,
  type RobotPart,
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
];

export function cloneRobotFixture(fixture: RoboticsProject): RoboticsProject {
  return structuredClone(fixture);
}

export {
  PAN_TILT_2DOF,
  ARM_3DOF,
  ARM_4DOF_GRIPPER,
  CARTESIAN_3DOF,
  SCARA_4DOF,
  TWIN_ARM_TURRET,
  ROVER_2WD,
  ROVER_4WD,
  GRIPPER_GRASP_TEST,
  MOBILE_MANIPULATOR,
  PARALLELOGRAM_ARM_4DOF,
  QUADRUPED_8DOF,
  ROBOT_HAND_3FINGER,
  IMPORTED_MESH_BRACKET,
  TWO_ARM_WORKCELL_SCENE,
};
