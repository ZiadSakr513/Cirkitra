import { MATERIALS, type MaterialId } from "./materials.ts";
import {
  mat3FromEulerDeg,
  mat3FromQuat,
  mat3Mul,
  mat3Transpose,
  mat3Vec,
  quatFromMat3,
  quatMul,
  vecAdd,
  vecScale,
  vecSub,
} from "./math.ts";
import type { Mat3, Quat } from "./math.ts";
import { meshAssetCollisionProxy, type RobotMeshAsset } from "./mesh.ts";
import type { RobotLink, RobotPart, RoboticsProject, Vec3 } from "./schema.ts";

type MeshAssetMap = Readonly<Record<string, RobotMeshAsset>> | undefined;

export interface PartDefaults {
  plate: {
    cornerRadius: number;
    holes: "none" | "corners" | "grid" | "slot";
    material: MaterialId;
  };
  disc: {
    thickness: number;
    teeth: boolean;
    holes: "none" | "boltCircle" | "center";
    material: MaterialId;
  };
  link: {
    width: number;
    thickness: number;
    lighteningHoles: boolean;
    material: MaterialId;
  };
  bracket: {
    width: number;
    height: number;
    depth: number;
    thickness: number;
    material: MaterialId;
  };
  gripper: {
    fingerLength: number;
    width: number;
    opening: number;
    material: MaterialId;
  };
  fastener: {
    screw: { length: number; radius: number; material: MaterialId };
    standoff: { length: number; radius: number; material: MaterialId };
    foot: { length: number; radius: number; material: MaterialId };
  };
  wheel: { width: number; tread: "street" | "offroad"; hub: "none" | "standard"; material: MaterialId };
  rod: { radius: number; material: MaterialId };
  rail: { width: number; height: number; material: MaterialId };
}

/** Default dimensions and materials used when a part omits optional fields. */
export const PART_DEFAULTS: PartDefaults = {
  plate: { cornerRadius: 0.004, holes: "none", material: "aluminum" },
  disc: { thickness: 0.006, teeth: false, holes: "none", material: "aluminum" },
  link: { width: 0.024, thickness: 0.012, lighteningHoles: false, material: "aluminum" },
  // Link width runs along X (in the swing plane), thickness along Y (pivot axis).
  bracket: { width: 0.08, height: 0.06, depth: 0.05, thickness: 0.004, material: "aluminum" },
  gripper: { fingerLength: 0.065, width: 0.06, opening: 0.035, material: "plastic" },
  fastener: {
    screw: { length: 0.012, radius: 0.003, material: "steel" },
    standoff: { length: 0.025, radius: 0.0035, material: "brass" },
    foot: { length: 0.005, radius: 0.008, material: "rubber" },
  },
  wheel: { width: 0.024, tread: "street", hub: "standard", material: "rubber" },
  rod: { radius: 0.006, material: "aluminum" },
  rail: { width: 0.02, height: 0.012, material: "steel" },
};

export type GripperDimensions = {
  fingerLength: number;
  width: number;
  opening: number;
  jawThickness: number;
  jawWidthX: number;
  palmLength: number;
  jawLength: number;
  palmX: number;
  /** Jaw center offset when fully open (also the collision-bounds position). */
  jawCenterY: number;
  /** Jaw center offset when fully closed (jaws nearly touching). */
  closedCenterY: number;
  /** Maximum per-jaw sliding travel from closed to fully open (meters). */
  jawTravel: number;
};

export function resolveGripperDimensions(part: Extract<RobotPart, { kind: "gripper" }>): GripperDimensions {
  const fingerLength = part.fingerLength ?? PART_DEFAULTS.gripper.fingerLength;
  const width = part.width ?? PART_DEFAULTS.gripper.width;
  const requestedOpening = part.opening ?? PART_DEFAULTS.gripper.opening;
  const jawThickness = Math.min(0.016, Math.max(0.006, width * 0.16));
  const jawWidthX = Math.max(0.014, Math.min(0.03, width * 0.55));
  const maxOpening = Math.max(0, width - 2 * jawThickness);
  const opening = Math.min(Math.max(0, requestedOpening), maxOpening);
  const palmLength = fingerLength * 0.35;
  const jawLength = fingerLength * 0.65;
  const closedCenterY = jawThickness / 2 + 0.0008;
  const jawTravel = opening / 2;
  return {
    fingerLength,
    width,
    opening,
    jawThickness,
    jawWidthX,
    palmLength,
    jawLength,
    palmX: 0.036,
    jawCenterY: closedCenterY + jawTravel,
    closedCenterY,
    jawTravel,
  };
}

/** Nominal gripper jaw force per jaw for a servo torque (rack-and-pinion lever arm). */
export const GRIPPER_JAW_LEVER_ARM_M = 0.012;
export const GRIPPER_JAW_FRICTION = 1.1;

export interface GripperJawSpec {
  sign: 1 | -1;
  /** Jaw body origin in the link frame when the jaws are fully closed. */
  closedOrigin: Vec3;
  /** Jaw body orientation in the link frame (equals the part rotation). */
  quaternion: Quat;
  /** Unit slide axis in the jaw body frame pointing outward from the gripper centre. */
  axis: Vec3;
  /** Collision/jaw box size in the jaw body frame. */
  size: Vec3;
  /** Maximum slide travel from closed to fully open (meters). */
  travel: number;
  /** Mass of the jaw derived from jaw material density. */
  massKg: number;
  friction: number;
}

/** Palm-only collision shape of a gripper part in the link frame. */
export function gripperPalmShape(part: Extract<RobotPart, { kind: "gripper" }>): Extract<CollisionShape, { type: "box" }> {
  const dims = resolveGripperDimensions(part);
  const translation = part.origin ?? [0, 0, 0];
  const rotation = mat3FromEulerDeg(part.rotationDeg ?? [0, 0, 0]);
  return {
    type: "box",
    size: [dims.palmX, dims.width, dims.palmLength],
    origin: vecAdd(translation, mat3Vec(rotation, [0, 0, dims.palmLength / 2])),
    quaternion: quatFromMat3(rotation),
  };
}

/**
 * Physical jaw bodies for an actuated gripper. Each jaw slides along the
 * part-local +/-Y axis; sign=+1 is the +Y jaw ("right"), sign=-1 the -Y jaw.
 */
export function gripperJawSpecs(part: Extract<RobotPart, { kind: "gripper" }>): GripperJawSpec[] {
  const dims = resolveGripperDimensions(part);
  const translation = part.origin ?? [0, 0, 0];
  const rotation = mat3FromEulerDeg(part.rotationDeg ?? [0, 0, 0]);
  const quaternion = quatFromMat3(rotation);
  const jawMaterial = MATERIALS.aluminum;
  const jawZ = dims.palmLength + dims.jawLength / 2;
  const size: Vec3 = [dims.jawWidthX, dims.jawThickness, dims.jawLength];
  const massKg = jawMaterial.densityKgM3 * size[0] * size[1] * size[2];
  return ([-1, 1] as const).map((sign) => ({
    sign,
    closedOrigin: vecAdd(translation, mat3Vec(rotation, [0, sign * dims.closedCenterY, jawZ])),
    quaternion,
    // The jaw body shares the part rotation, so the outward part-local +/-Y
    // direction is simply [0, sign, 0] in both part and jaw body coordinates.
    axis: [0, sign, 0] as Vec3,
    size,
    travel: dims.jawTravel,
    massKg,
    friction: GRIPPER_JAW_FRICTION,
  }));
}

export function defaultPartMaterial(part: RobotPart): MaterialId {
  if (part.material) return part.material;
  switch (part.kind) {
    case "plate":
      return PART_DEFAULTS.plate.material;
    case "disc":
      return PART_DEFAULTS.disc.material;
    case "link":
      return PART_DEFAULTS.link.material;
    case "bracket":
      return PART_DEFAULTS.bracket.material;
    case "gripper":
      return PART_DEFAULTS.gripper.material;
    case "fastener":
      return PART_DEFAULTS.fastener[part.style].material;
    case "wheel":
      return PART_DEFAULTS.wheel.material;
    case "rod":
      return PART_DEFAULTS.rod.material;
    case "rail":
      return PART_DEFAULTS.rail.material;
    case "mesh":
      return "aluminum";
  }
}

export interface LocalPrimitive {
  shape: "box" | "cylinder";
  /** Full box extents [x, y, z] when shape is "box". */
  size?: Vec3;
  /** Cylinder radius/height when shape is "cylinder". */
  radius?: number;
  height?: number;
  /** Primitive center in the part-local frame. */
  center: Vec3;
}

export function partLocalPrimitives(part: RobotPart): LocalPrimitive[] {
  switch (part.kind) {
    case "plate":
      return [{ shape: "box", size: [...part.size] as Vec3, center: [0, 0, 0] }];
    case "disc":
      return [
        {
          shape: "cylinder",
          radius: part.radius,
          height: part.thickness ?? PART_DEFAULTS.disc.thickness,
          center: [0, 0, 0],
        },
      ];
    case "link": {
      const width = part.width ?? PART_DEFAULTS.link.width;
      const thickness = part.thickness ?? PART_DEFAULTS.link.thickness;
      return [
        {
          shape: "box",
          size: [width, thickness, part.length],
          center: [0, 0, part.length / 2],
        },
      ];
    }
    case "bracket":
      return [
        {
          shape: "box",
          size: [
            part.width ?? PART_DEFAULTS.bracket.width,
            part.depth ?? PART_DEFAULTS.bracket.depth,
            part.height ?? PART_DEFAULTS.bracket.height,
          ],
          center: [0, 0, 0],
        },
      ];
    case "gripper": {
      const dims = resolveGripperDimensions(part);
      return [
        {
          shape: "box",
          size: [dims.palmX, dims.width, dims.palmLength],
          center: [0, 0, dims.palmLength / 2],
        },
        {
          shape: "box",
          size: [dims.jawWidthX, dims.jawThickness, dims.jawLength],
          center: [0, dims.jawCenterY, dims.palmLength + dims.jawLength / 2],
        },
        {
          shape: "box",
          size: [dims.jawWidthX, dims.jawThickness, dims.jawLength],
          center: [0, -dims.jawCenterY, dims.palmLength + dims.jawLength / 2],
        },
      ];
    }
    case "fastener": {
      const defaults = PART_DEFAULTS.fastener[part.style];
      return [
        {
          shape: "cylinder",
          radius: part.radius ?? defaults.radius,
          height: part.length ?? defaults.length,
          center: [0, 0, 0],
        },
      ];
    }
    case "wheel":
      return [
        {
          shape: "cylinder",
          radius: part.radius,
          height: part.width ?? PART_DEFAULTS.wheel.width,
          center: [0, 0, 0],
        },
      ];
    case "rod":
      return [
        {
          shape: "cylinder",
          radius: part.radius ?? PART_DEFAULTS.rod.radius,
          height: part.length,
          center: [0, 0, part.length / 2],
        },
      ];
    case "rail": {
      const width = part.width ?? PART_DEFAULTS.rail.width;
      const height = part.height ?? PART_DEFAULTS.rail.height;
      return [
        {
          shape: "box",
          size: [width, height, part.length],
          center: [0, 0, part.length / 2],
        },
      ];
    }
    case "mesh":
      // Conservative box proxy for imported meshes (visual geometry comes from meshAssets).
      return [{ shape: "box", size: [...part.proxySize] as Vec3, center: [...(part.proxyCenter ?? [0, 0, 0])] as Vec3 }];
  }
}

export type CollisionShape =
  | { type: "box"; size: Vec3; origin: Vec3; quaternion: Quat }
  | { type: "cylinder"; radius: number; height: number; origin: Vec3; quaternion: Quat }
  | {
    type: "convex";
    /** Hull vertices relative to the shape origin/frame (already scaled to meters). */
    vertices: Vec3[];
    faces: Array<[number, number, number]>;
    origin: Vec3;
    quaternion: Quat;
  };

/** Collision primitives for a part, already transformed into the link frame. */
export function partCollisionShapes(part: RobotPart, meshAssets?: MeshAssetMap): CollisionShape[] {
  const translation = part.origin ?? [0, 0, 0];
  const rotation = mat3FromEulerDeg(part.rotationDeg ?? [0, 0, 0]);
  const partQuaternion = quatFromMat3(rotation);
  if (part.kind === "mesh" && meshAssets) {
    const asset = meshAssets[part.assetId];
    if (asset) {
      const proxy = meshAssetCollisionProxy(asset);
      const scale = part.scale ?? 1;
      if (proxy.kind === "convex") {
        return [{
          type: "convex",
          vertices: proxy.vertices.map((vertex) => vecScale(vertex, scale)),
          faces: proxy.faces,
          origin: translation,
          quaternion: partQuaternion,
        }];
      }
      const half = vecScale(proxy.size, scale);
      const center = vecScale(proxy.center, scale);
      return [{
        type: "box",
        size: half,
        origin: vecAdd(translation, mat3Vec(rotation, center)),
        quaternion: partQuaternion,
      }];
    }
  }
  const identity: Quat = [1, 0, 0, 0];
  return partLocalPrimitives(part).map((primitive) => {
    const origin = vecAdd(translation, mat3Vec(rotation, primitive.center));
    const quaternion = quatMul(partQuaternion, identity);
    if (primitive.shape === "box") {
      return {
        type: "box",
        size: [...primitive.size!] as Vec3,
        origin,
        quaternion,
      };
    }
    return {
      type: "cylinder",
      radius: primitive.radius!,
      height: primitive.height!,
      origin,
      quaternion,
    };
  });
}

export interface Aabb {
  min: Vec3;
  max: Vec3;
}

function expandAabbForShape(shape: CollisionShape, min: Vec3, max: Vec3): void {
  const rotation = mat3FromQuat(shape.quaternion);
  if (shape.type === "convex") {
    for (const vertex of shape.vertices) {
      const rotated = mat3Vec(rotation, vertex);
      for (let axis = 0; axis < 3; axis += 1) {
        const value = shape.origin[axis] + rotated[axis];
        min[axis] = Math.min(min[axis], value);
        max[axis] = Math.max(max[axis], value);
      }
    }
    return;
  }
  const half: Vec3 = shape.type === "box"
    ? [shape.size[0] / 2, shape.size[1] / 2, shape.size[2] / 2]
    : [shape.radius, shape.radius, shape.height / 2];
  for (let axis = 0; axis < 3; axis += 1) {
    const row = axis * 3;
    const extent =
      Math.abs(rotation[row]) * half[0] +
      Math.abs(rotation[row + 1]) * half[1] +
      Math.abs(rotation[row + 2]) * half[2];
    min[axis] = Math.min(min[axis], shape.origin[axis] - extent);
    max[axis] = Math.max(max[axis], shape.origin[axis] + extent);
  }
}

/** Axis-aligned bounds of a single part in its link frame. */
export function partAabb(part: RobotPart, meshAssets?: MeshAssetMap): Aabb {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const shape of partCollisionShapes(part, meshAssets)) expandAabbForShape(shape, min, max);
  return { min, max };
}

/** World/link-frame axis-aligned bounding box of all collision shapes in a link. */
export function linkAabb(link: RobotLink, meshAssets?: MeshAssetMap): Aabb {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let count = 0;
  for (const part of link.parts) {
    for (const shape of partCollisionShapes(part, meshAssets)) {
      expandAabbForShape(shape, min, max);
      count += 1;
    }
  }
  if (count === 0) throw new Error(`Link "${link.id}" has no mechanical parts.`);
  return { min, max };
}

export interface InertiaTensor {
  ixx: number;
  iyy: number;
  izz: number;
  ixy: number;
  ixz: number;
  iyz: number;
}

function diagonalInertia(ixx: number, iyy: number, izz: number): InertiaTensor {
  return { ixx, iyy, izz, ixy: 0, ixz: 0, iyz: 0 };
}

function inertiaToMatrix(inertia: InertiaTensor): Mat3 {
  return [
    inertia.ixx, inertia.ixy, inertia.ixz,
    inertia.ixy, inertia.iyy, inertia.iyz,
    inertia.ixz, inertia.iyz, inertia.izz,
  ];
}

function matrixToInertia(m: Mat3): InertiaTensor {
  return {
    ixx: m[0],
    iyy: m[4],
    izz: m[8],
    ixy: m[1],
    ixz: m[2],
    iyz: m[5],
  };
}

function scaleInertia(inertia: InertiaTensor, scale: number): InertiaTensor {
  return {
    ixx: inertia.ixx * scale,
    iyy: inertia.iyy * scale,
    izz: inertia.izz * scale,
    ixy: inertia.ixy * scale,
    ixz: inertia.ixz * scale,
    iyz: inertia.iyz * scale,
  };
}

function addInertia(a: InertiaTensor, b: InertiaTensor): InertiaTensor {
  return {
    ixx: a.ixx + b.ixx,
    iyy: a.iyy + b.iyy,
    izz: a.izz + b.izz,
    ixy: a.ixy + b.ixy,
    ixz: a.ixz + b.ixz,
    iyz: a.iyz + b.iyz,
  };
}

function rotateInertia(inertia: InertiaTensor, rotation: Mat3): InertiaTensor {
  const rotated = mat3Mul(rotation, mat3Mul(inertiaToMatrix(inertia), mat3Transpose(rotation)));
  return matrixToInertia(rotated);
}

/** Parallel-axis shift of an inertia tensor when translating the reference point by offset. */
function shiftInertia(inertia: InertiaTensor, massKg: number, offset: Vec3): InertiaTensor {
  const [dx, dy, dz] = offset;
  const d2 = dx * dx + dy * dy + dz * dz;
  return {
    ixx: inertia.ixx + massKg * (d2 - dx * dx),
    iyy: inertia.iyy + massKg * (d2 - dy * dy),
    izz: inertia.izz + massKg * (d2 - dz * dz),
    ixy: inertia.ixy - massKg * dx * dy,
    ixz: inertia.ixz - massKg * dx * dz,
    iyz: inertia.iyz - massKg * dy * dz,
  };
}

interface MassComponent {
  massKg: number;
  center: Vec3;
  inertia: InertiaTensor;
  friction: number;
}

function primitiveMassProperties(
  primitive: LocalPrimitive,
  densityKgM3: number,
): { massKg: number; inertia: InertiaTensor } {
  if (primitive.shape === "box") {
    const [sx, sy, sz] = primitive.size!;
    const massKg = densityKgM3 * sx * sy * sz;
    return {
      massKg,
      inertia: diagonalInertia(
        (massKg * (sy * sy + sz * sz)) / 12,
        (massKg * (sx * sx + sz * sz)) / 12,
        (massKg * (sx * sx + sy * sy)) / 12,
      ),
    };
  }
  const radius = primitive.radius!;
  const height = primitive.height!;
  const massKg = densityKgM3 * Math.PI * radius * radius * height;
  const side = (massKg * (3 * radius * radius + height * height)) / 12;
  const axial = (massKg * radius * radius) / 2;
  return { massKg, inertia: diagonalInertia(side, side, axial) };
}

function meshMassComponent(
  part: Extract<RobotPart, { kind: "mesh" }>,
  material: (typeof MATERIALS)[MaterialId],
  translation: Vec3,
  rotation: Mat3,
  meshAssets?: MeshAssetMap,
): MassComponent {
  const scale = part.scale ?? 1;
  const asset = meshAssets?.[part.assetId];
  let volume: number;
  let extent: Vec3;
  let localCenter: Vec3;
  if (asset) {
    const proxy = meshAssetCollisionProxy(asset);
    if (proxy.kind === "convex") {
      volume = proxy.volume * scale ** 3;
      localCenter = vecScale(proxy.centroid, scale);
      const min: Vec3 = [Infinity, Infinity, Infinity];
      const max: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (const vertex of proxy.vertices) {
        for (let axis = 0; axis < 3; axis += 1) {
          const value = vertex[axis]! * scale;
          if (value < min[axis]) min[axis] = value;
          if (value > max[axis]) max[axis] = value;
        }
      }
      extent = [
        Math.max(1e-4, max[0] - min[0]),
        Math.max(1e-4, max[1] - min[1]),
        Math.max(1e-4, max[2] - min[2]),
      ];
    } else {
      volume = proxy.volume * scale ** 3;
      localCenter = vecScale(proxy.center, scale);
      extent = vecScale(proxy.size, scale);
    }
  } else {
    // Schema-only fallback: conservative box stored on the part.
    const size: Vec3 = [Math.max(1e-4, part.proxySize[0]), Math.max(1e-4, part.proxySize[1]), Math.max(1e-4, part.proxySize[2])];
    volume = size[0] * size[1] * size[2];
    extent = size;
    localCenter = [...(part.proxyCenter ?? [0, 0, 0])] as Vec3;
  }
  const massKg = part.massKg ?? Math.max(Number.EPSILON, material.densityKgM3 * volume);
  const [sx, sy, sz] = extent;
  const localInertia = diagonalInertia(
    (massKg * (sy * sy + sz * sz)) / 12,
    (massKg * (sx * sx + sz * sz)) / 12,
    (massKg * (sx * sx + sy * sy)) / 12,
  );
  return {
    massKg,
    center: vecAdd(translation, mat3Vec(rotation, localCenter)),
    inertia: rotateInertia(localInertia, rotation),
    friction: material.friction,
  };
}

function partMassComponents(part: RobotPart, meshAssets?: MeshAssetMap): MassComponent[] {
  const materialId = defaultPartMaterial(part);
  const material = MATERIALS[materialId];
  const translation = part.origin ?? [0, 0, 0];
  const rotation = mat3FromEulerDeg(part.rotationDeg ?? [0, 0, 0]);
  if (part.kind === "mesh") {
    return [meshMassComponent(part, material, translation, rotation, meshAssets)];
  }
  return partLocalPrimitives(part).map((primitive) => {
    const local = primitiveMassProperties(primitive, material.densityKgM3);
    const center = vecAdd(translation, mat3Vec(rotation, primitive.center));
    return {
      massKg: local.massKg,
      center,
      inertia: rotateInertia(local.inertia, rotation),
      friction: material.friction,
    };
  });
}

export interface LinkPhysical {
  massKg: number;
  centerOfMass: Vec3;
  inertiaKgM2: InertiaTensor;
  friction: number;
}

export interface RobotPhysicalSummary {
  totalMassKg: number;
  links: Record<string, LinkPhysical>;
}

function assertFinitePhysical(physical: LinkPhysical, linkId: string): void {
  if (!Number.isFinite(physical.massKg) || physical.massKg <= 0) {
    throw new Error(`Link "${linkId}" must have positive finite mass.`);
  }
  for (const value of [...physical.centerOfMass, ...Object.values(physical.inertiaKgM2), physical.friction]) {
    if (!Number.isFinite(value)) throw new Error(`Link "${linkId}" has non-finite physical properties.`);
  }
  if (physical.inertiaKgM2.ixx <= 0 || physical.inertiaKgM2.iyy <= 0 || physical.inertiaKgM2.izz <= 0) {
    throw new Error(`Link "${linkId}" must have positive diagonal inertia.`);
  }
  if (physical.friction < 0) throw new Error(`Link "${linkId}" has negative friction.`);
}

/**
 * Compute a link's physical properties from its parts and material densities.
 * Holes and engraved details are visual only; collision/mass primitives use the
 * conservative outer geometry listed in localPrimitives().
 */
export function computeLinkPhysical(link: RobotLink, meshAssets?: MeshAssetMap): LinkPhysical {
  const components = link.parts.flatMap((part) => partMassComponents(part, meshAssets));
  let derivedMass = 0;
  const weightedCenter: Vec3 = [0, 0, 0];
  let weightedFriction = 0;
  for (const component of components) {
    derivedMass += component.massKg;
    weightedCenter[0] += component.massKg * component.center[0];
    weightedCenter[1] += component.massKg * component.center[1];
    weightedCenter[2] += component.massKg * component.center[2];
    weightedFriction += component.massKg * component.friction;
  }
  if (!(derivedMass > 0)) throw new Error(`Link "${link.id}" has zero derived mass.`);

  const derivedCenter = vecScale(weightedCenter, 1 / derivedMass);
  let inertia = diagonalInertia(0, 0, 0);
  for (const component of components) {
    const offset = vecSub(component.center, derivedCenter);
    inertia = addInertia(inertia, shiftInertia(component.inertia, component.massKg, offset));
  }

  let massKg = derivedMass;
  if (link.massKg !== undefined) {
    const scale = link.massKg / derivedMass;
    massKg = link.massKg;
    inertia = scaleInertia(inertia, scale);
  }

  let centerOfMass = derivedCenter;
  if (link.centerOfMass !== undefined) {
    const offset = vecSub(link.centerOfMass, derivedCenter);
    inertia = shiftInertia(inertia, massKg, offset);
    centerOfMass = [...link.centerOfMass] as Vec3;
  }

  if (link.inertiaDiagonalKgM2 !== undefined) {
    inertia = diagonalInertia(
      link.inertiaDiagonalKgM2[0],
      link.inertiaDiagonalKgM2[1],
      link.inertiaDiagonalKgM2[2],
    );
  }

  const friction = link.friction !== undefined ? link.friction : weightedFriction / derivedMass;
  const physical: LinkPhysical = { massKg, centerOfMass, inertiaKgM2: inertia, friction };
  assertFinitePhysical(physical, link.id);
  return physical;
}

/** Compute physical summaries for every link plus the robot's total mass. */
export function summarizeRobotPhysical(robot: RoboticsProject): RobotPhysicalSummary {
  const links: Record<string, LinkPhysical> = {};
  let totalMassKg = 0;
  for (const link of robot.links) {
    const physical = computeLinkPhysical(link, robot.meshAssets);
    links[link.id] = physical;
    totalMassKg += physical.massKg;
  }
  return { totalMassKg, links };
}

export function partMassKg(part: RobotPart, meshAssets?: MeshAssetMap): number {
  const material = MATERIALS[defaultPartMaterial(part)];
  if (part.kind === "mesh") {
    return meshMassComponent(part, material, [0, 0, 0], mat3FromEulerDeg([0, 0, 0]), meshAssets).massKg;
  }
  return partLocalPrimitives(part).reduce(
    (sum, primitive) => sum + primitiveMassProperties(primitive, material.densityKgM3).massKg,
    0,
  );
}

// Re-exported for Phase 3's visual builder so it uses the same part transforms.
export function partTransform(part: RobotPart): { translation: Vec3; rotation: Mat3; quaternion: Quat } {
  const translation = part.origin ?? [0, 0, 0];
  const rotation = mat3FromEulerDeg(part.rotationDeg ?? [0, 0, 0]);
  return { translation, rotation, quaternion: quatFromMat3(rotation) };
}
