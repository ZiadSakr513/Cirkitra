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

export const VALID_ROBOT_FIXTURES: readonly RoboticsProject[] = [
  PAN_TILT_2DOF,
  ARM_3DOF,
  ARM_4DOF_GRIPPER,
];

export function cloneRobotFixture(fixture: RoboticsProject): RoboticsProject {
  return structuredClone(fixture);
}

export { PAN_TILT_2DOF, ARM_3DOF, ARM_4DOF_GRIPPER };
