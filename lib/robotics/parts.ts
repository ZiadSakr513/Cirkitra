import type { RobotPart, RobotPartMaterial, Vec3 } from "./schema.ts";

/**
 * Pure, deterministic builders for the procedural mechanical hardware kit.
 * Output is plain data (primitive descriptors) so it runs in Node tests without
 * three.js; `app/robot-parts-three.ts` turns descriptors into renderables.
 *
 * Frames: +Z up. roundedBox/cylinder/sphere primitives are centered on their
 * `position`; cylinder/torus axes are local +Z (before rotationDeg).
 * Links, struts, brackets and grippers grow upward from z=0.
 *
 * Joint convention (pitch joints rotate about local Y):
 * - every `link` starts with a clevis fork (two cheeks at y = ±CHEEK_OFFSET)
 *   wrapping the parent link's rounded end boss, and ends at z=length with its
 *   own rounded boss for the child link's fork;
 * - each joint's bearing drum, caps and axle bolts are rendered by the joint
 *   module (`buildClevisJointModule`) in the joint frame (+Z along joint.axis).
 *
 * Mechanical only: no servo bodies, horns, PCBs, lenses, LEDs or wires.
 */

/** Inner gap between fork cheeks (meters). */
export const FORK_GAP = 0.022;
/** Thickness of each fork cheek. */
export const CHEEK_THICKNESS = 0.005;
/** Distance from the link center plane to a fork cheek center. */
export const CHEEK_OFFSET = FORK_GAP / 2 + CHEEK_THICKNESS / 2; // 0.0135
/** Outer face of fork cheeks measured from the link center plane. */
export const CHEEK_OUTER = CHEEK_OFFSET + CHEEK_THICKNESS / 2; // 0.016
/** Default thickness of central link webs / struts. */
export const WEB_THICKNESS = 0.018;
/** Radius of the dark anodized joint bearing drum. */
export const JOINT_DRUM_RADIUS = 0.013;
/** Radius of each outer bearing cap. */
export const JOINT_CAP_RADIUS = 0.0122;
/** Center of the bearing caps beyond the cheek outer face. */
export const JOINT_CAP_OFFSET = CHEEK_OUTER + 0.0013;
/** Outer reach of the axle bolt heads. */
export const JOINT_AXLE_OFFSET = CHEEK_OUTER + 0.0054;

export type PartPrimitiveShape = "roundedBox" | "cylinder" | "sphere" | "torus" | "lathe" | "extrudedPlate";

export interface ExtrudeHole {
  x: number;
  y: number;
  r: number;
}

export interface ExtrudeSlot {
  x: number;
  y: number;
  width: number;
  height: number;
  r?: number;
}

export type ExtrudePlane = "xy" | "xz" | "yz";

export interface PartPrimitiveParams {
  size?: Vec3;
  radius?: number;
  radiusTop?: number;
  radiusBottom?: number;
  height?: number;
  segments?: number;
  tube?: number;
  radialSegments?: number;
  tubularSegments?: number;
  points?: Array<[number, number]>;
  /** extrudedPlate: 2D profile plane. */
  plane?: ExtrudePlane;
  /** extrudedPlate: closed CCW outline in profile coordinates. */
  outline?: Array<[number, number]>;
  holes?: ExtrudeHole[];
  slots?: ExtrudeSlot[];
  thickness?: number;
  bevel?: number;
}

export interface PartPrimitive {
  shape: PartPrimitiveShape;
  params: PartPrimitiveParams;
  position?: Vec3;
  rotationDeg?: Vec3;
  material: RobotPartMaterial;
  castShadow?: boolean;
  receiveShadow?: boolean;
}

export interface BuiltPart {
  origin?: Vec3;
  rotationDeg?: Vec3;
  primitives: PartPrimitive[];
}

type Polygon = Array<[number, number]>;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundedBoxPrimitive(
  size: Vec3,
  radius: number,
  material: RobotPartMaterial,
  position: Vec3 = [0, 0, 0],
  options: { rotationDeg?: Vec3; castShadow?: boolean; receiveShadow?: boolean } = {},
): PartPrimitive {
  const maxRadius = Math.min(size[0], size[1], size[2]) * 0.45;
  return {
    shape: "roundedBox",
    params: { size: [...size] as Vec3, radius: Math.max(0.0002, Math.min(radius, maxRadius)) },
    position: [...position] as Vec3,
    material,
    ...(options.rotationDeg ? { rotationDeg: [...options.rotationDeg] as Vec3 } : {}),
    castShadow: options.castShadow ?? true,
    receiveShadow: options.receiveShadow ?? true,
  };
}

function cylinderPrimitive(
  radiusTop: number,
  radiusBottom: number,
  height: number,
  segments: number,
  material: RobotPartMaterial,
  position: Vec3 = [0, 0, 0],
  options: { rotationDeg?: Vec3; castShadow?: boolean; receiveShadow?: boolean } = {},
): PartPrimitive {
  return {
    shape: "cylinder",
    params: { radiusTop, radiusBottom, height, segments },
    position: [...position] as Vec3,
    material,
    ...(options.rotationDeg ? { rotationDeg: [...options.rotationDeg] as Vec3 } : {}),
    castShadow: options.castShadow ?? true,
    receiveShadow: options.receiveShadow ?? true,
  };
}

function torusPrimitive(
  radius: number,
  tube: number,
  material: RobotPartMaterial,
  position: Vec3 = [0, 0, 0],
  options: { rotationDeg?: Vec3; castShadow?: boolean } = {},
): PartPrimitive {
  return {
    shape: "torus",
    params: { radius, tube, radialSegments: 12, tubularSegments: 32 },
    position: [...position] as Vec3,
    material,
    ...(options.rotationDeg ? { rotationDeg: [...options.rotationDeg] as Vec3 } : {}),
    castShadow: options.castShadow ?? true,
    receiveShadow: true,
  };
}

function extrudedPlatePrimitive(
  plane: ExtrudePlane,
  outline: Polygon,
  thickness: number,
  material: RobotPartMaterial,
  position: Vec3 = [0, 0, 0],
  options: { holes?: ExtrudeHole[]; slots?: ExtrudeSlot[]; bevel?: number; castShadow?: boolean } = {},
): PartPrimitive {
  return {
    shape: "extrudedPlate",
    params: {
      plane,
      outline: outline.map(([x, y]) => [x, y] as [number, number]),
      ...(options.holes?.length ? { holes: options.holes.map((hole) => ({ ...hole })) } : {}),
      ...(options.slots?.length ? { slots: options.slots.map((slot) => ({ ...slot })) } : {}),
      thickness,
      bevel: options.bevel ?? Math.min(0.0006, thickness * 0.22),
    },
    position: [...position] as Vec3,
    material,
    castShadow: options.castShadow ?? true,
    receiveShadow: true,
  };
}

function hexBoltPrimitive(
  radius: number,
  height: number,
  material: RobotPartMaterial,
  position: Vec3,
  rotationDeg?: Vec3,
): PartPrimitive {
  return cylinderPrimitive(radius, radius, height, 6, material, position, {
    ...(rotationDeg ? { rotationDeg } : {}),
    castShadow: false,
  });
}

// ---------------------------------------------------------------------------
// 2D outline helpers (counter-clockwise closed polygons)
// ---------------------------------------------------------------------------

function arcPoints(cx: number, cy: number, radius: number, startDeg: number, endDeg: number, segments: number): Polygon {
  const points: Polygon = [];
  for (let i = 0; i <= segments; i += 1) {
    const angle = ((startDeg + ((endDeg - startDeg) * i) / segments) * Math.PI) / 180;
    points.push([cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius]);
  }
  return points;
}

function roundedRectOutline(width: number, height: number, radius: number, cx = 0, cy = 0, segments = 5): Polygon {
  const hw = width / 2;
  const hh = height / 2;
  const r = clamp(radius, 0.0002, Math.min(hw, hh) - 1e-5);
  const points: Polygon = [];
  // bottom-right (270°→360°), top-right (0°→90°), top-left (90°→180°), bottom-left (180°→270°)
  const corners: Array<[number, number, number, number]> = [
    [cx + hw - r, cy - hh + r, -90, 0],
    [cx + hw - r, cy + hh - r, 0, 90],
    [cx - hw + r, cy + hh - r, 90, 180],
    [cx - hw + r, cy - hh + r, 180, 270],
  ];
  for (const [ccx, ccy, start, end] of corners) {
    points.push(...arcPoints(ccx, ccy, r, start, end, segments));
  }
  return dedupeOutline(points);
}

function circleOutline(radius: number, segments = 56): Polygon {
  const points: Polygon = [];
  for (let i = 0; i < segments; i += 1) {
    const angle = (i / segments) * Math.PI * 2;
    points.push([Math.cos(angle) * radius, Math.sin(angle) * radius]);
  }
  return points;
}

function toothedOutline(radius: number, teeth = 28, toothDepth = radius * 0.05): Polygon {
  const root = radius - toothDepth;
  const points: Polygon = [];
  const step = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i += 1) {
    const base = i * step;
    const angles: Array<[number, number]> = [
      [base, root],
      [base + step * 0.2, root],
      [base + step * 0.32, radius],
      [base + step * 0.62, radius],
      [base + step * 0.74, root],
    ];
    for (const [angle, r] of angles) {
      points.push([Math.cos(angle) * r, Math.sin(angle) * r]);
    }
  }
  return points;
}

function dedupeOutline(points: Polygon): Polygon {
  const result: Polygon = [];
  for (const point of points) {
    const previous = result[result.length - 1];
    if (!previous || Math.hypot(point[0] - previous[0], point[1] - previous[1]) > 1e-6) {
      result.push(point);
    }
  }
  if (result.length > 1) {
    const first = result[0];
    const last = result[result.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-6) result.pop();
  }
  return result;
}

/**
 * Arm web outline in profile coordinates (x = width, y = length): straight sides
 * with a rounded bottom and a rounded end boss centered at (0, length).
 */
function webOutline(length: number, width: number, bottom = 0.01): Polygon {
  const half = width / 2;
  const br = Math.min(0.006, half * 0.5);
  const points: Polygon = [];
  // bottom-right corner (270°→360°)
  points.push(...arcPoints(half - br, bottom + br, br, -90, 0, 4));
  // top boss semicircle around (0, length) from 0°→180°
  points.push(...arcPoints(0, length, half, 0, 180, 20));
  // bottom-left corner (180°→270°)
  points.push(...arcPoints(-half + br, bottom + br, br, 180, 270, 4));
  return dedupeOutline(points);
}

/**
 * Fork cheek outline in profile coordinates (x = width, y = up): semicircular
 * bottom around the pivot at (0,0), straight sides and rounded top corners.
 */
function cheekOutline(forkLen: number, radius: number): Polygon {
  const tr = Math.min(radius * 0.55, 0.008, Math.max(0.002, forkLen * 0.28));
  const length = Math.max(forkLen, tr * 2 + 0.002);
  const points: Polygon = [];
  // right side up to the top-right corner
  points.push([radius, 0]);
  points.push(...arcPoints(radius - tr, length - tr, tr, 0, 90, 4));
  points.push(...arcPoints(-(radius - tr), length - tr, tr, 90, 180, 4));
  // bottom semicircle around pivot (0,0) from 180°→360°
  points.push(...arcPoints(0, 0, radius, 180, 360, 18));
  return dedupeOutline(points);
}

/** Tapered capsule outline between two centers with end radii. */
function taperedCapsuleOutline(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  ra: number,
  rb: number,
  segments = 8,
): Polygon {
  const length = Math.hypot(bx - ax, by - ay);
  if (length < 1e-6) return circleOutline(ra, 24);
  const angle = Math.atan2(by - ay, bx - ax);
  const toDeg = (rad: number) => (rad * 180) / Math.PI;
  const points: Polygon = [];
  // back arc around A: angle+90° → angle+270°
  points.push(...arcPoints(ax, ay, ra, toDeg(angle) + 90, toDeg(angle) + 270, segments));
  // front arc around B: angle-90° → angle+90°
  points.push(...arcPoints(bx, by, rb, toDeg(angle) - 90, toDeg(angle) + 90, segments));
  return dedupeOutline(points);
}

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

type PlatePart = Extract<RobotPart, { kind: "plate" }>;
type DiscPart = Extract<RobotPart, { kind: "disc" }>;
type LinkPart = Extract<RobotPart, { kind: "link" }>;
type StrutPart = Extract<RobotPart, { kind: "strut" }>;
type BracketPart = Extract<RobotPart, { kind: "bracket" }>;
type CameraPart = Extract<RobotPart, { kind: "camera" }>;
type GripperPart = Extract<RobotPart, { kind: "gripper" }>;
type ScrewPart = Extract<RobotPart, { kind: "screw" }>;
type StandoffPart = Extract<RobotPart, { kind: "standoff" }>;

function buildPlate(part: PlatePart): PartPrimitive[] {
  const [x, y, z] = part.size;
  const material = part.material ?? "aluminum-dark";
  const corner = clamp(part.cornerRadius ?? Math.min(0.008, Math.min(x, y) * 0.08), 0.0008, Math.min(x, y) * 0.45);
  const thickness = clamp(z, 0.001, 0.08);
  const holes: ExtrudeHole[] = [];
  const slots: ExtrudeSlot[] = [];
  const style = part.holes ?? "corners";
  const inset = Math.min(Math.min(x, y) * 0.14, 0.018);
  const holeR = clamp(Math.min(x, y) * 0.028, 0.0016, 0.0032);
  if (style === "corners" || style === "grid" || style === "slot") {
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        holes.push({ x: sx * (x / 2 - inset), y: sy * (y / 2 - inset), r: holeR });
      }
    }
  }
  if (style === "grid") {
    const cols = x >= 0.12 ? 5 : 3;
    const rows = y >= 0.09 ? 4 : 2;
    const pitchX = (x - inset * 2) / cols;
    const pitchY = (y - inset * 2) / rows;
    for (let i = 0; i < cols; i += 1) {
      for (let j = 0; j < rows; j += 1) {
        const px = -x / 2 + inset + pitchX * (i + 0.5);
        const py = -y / 2 + inset + pitchY * (j + 0.5);
        // Skip grid holes that would crowd the corner mounting holes.
        const nearCorner = Math.abs(px) > x / 2 - inset * 2.2 && Math.abs(py) > y / 2 - inset * 2.2;
        if (nearCorner) continue;
        holes.push({ x: px, y: py, r: holeR * 0.82 });
      }
    }
  }
  if (style === "slot") {
    const slotW = Math.max(0.012, x * 0.32);
    const slotH = clamp(y * 0.07, 0.004, 0.008);
    for (const sy of [-1, 1]) {
      slots.push({ x: 0, y: sy * y * 0.16, width: slotW, height: slotH, r: slotH / 2 });
    }
  }
  return [
    extrudedPlatePrimitive("xy", roundedRectOutline(x, y, corner), thickness, material, [0, 0, 0], {
      holes,
      slots,
    }),
  ];
}

function discPrimitives(
  radius: number,
  thickness: number,
  material: RobotPartMaterial,
  options: { teeth?: boolean; holes?: "none" | "boltCircle" | "center"; zCenter?: number } = {},
): PartPrimitive[] {
  const zCenter = options.zCenter ?? 0;
  const pitch = radius > 0.04 ? 8 : 6;
  const boltRadius = clamp(radius * 0.046, 0.0017, 0.003);
  const bore = options.holes === "none" ? 0 : clamp(radius * 0.16, 0.003, 0.011);
  const outline = options.teeth ? toothedOutline(radius, radius > 0.04 ? 30 : 22, radius * 0.045) : circleOutline(radius, radius > 0.04 ? 64 : 40);
  const primitives: PartPrimitive[] = [
    extrudedPlatePrimitive(
      "xy",
      outline,
      thickness,
      material,
      [0, 0, zCenter],
      { holes: bore > 0 ? [{ x: 0, y: 0, r: bore }] : [], bevel: Math.min(0.0007, thickness * 0.22) },
    ),
  ];
  if (options.holes === "boltCircle") {
    const boltPitch = radius * 0.68;
    for (let i = 0; i < pitch; i += 1) {
      const angle = (i / pitch) * Math.PI * 2 + Math.PI / pitch;
      primitives.push(
        hexBoltPrimitive(
          boltRadius,
          0.0016,
          "steel",
          [Math.cos(angle) * boltPitch, Math.sin(angle) * boltPitch, zCenter + thickness / 2 + 0.0007],
        ),
      );
    }
  } else if (options.holes === "center" && bore > 0) {
    primitives.push(
      cylinderPrimitive(bore * 1.45, bore * 1.45, 0.0018, 24, "aluminum-dark", [0, 0, zCenter + thickness / 2 + 0.0008], {
        castShadow: false,
      }),
    );
    primitives.push(
      cylinderPrimitive(bore * 0.55, bore * 0.55, 0.0026, 16, "steel", [0, 0, zCenter + thickness / 2 + 0.002], {
        castShadow: false,
      }),
    );
  }
  return primitives;
}

function buildDisc(part: DiscPart): PartPrimitive[] {
  return discPrimitives(part.radius, clamp(part.thickness ?? 0.006, 0.002, 0.03), part.material ?? "aluminum", {
    teeth: part.teeth,
    holes: part.holes ?? "boltCircle",
  });
}

function webHoles(length: number, width: number, startY: number, holeR: number, count: number): ExtrudeHole[] {
  const endY = length - width / 2 - holeR - 0.005;
  const firstY = startY + holeR + 0.004;
  const span = endY - firstY;
  if (span <= 0.002) return [];
  const minSpacing = holeR * 2 + 0.004;
  let n = count;
  while (n > 1 && (n - 1) * minSpacing > span) n -= 1;
  if (n <= 0) return [];
  const holes: ExtrudeHole[] = [];
  for (let i = 0; i < n; i += 1) {
    const y = n === 1 ? (firstY + endY) / 2 : firstY + (span * i) / (n - 1);
    holes.push({ x: 0, y, r: holeR });
  }
  return holes;
}

function buildLink(part: LinkPart): PartPrimitive[] {
  const length = part.length;
  const width = clamp(part.width ?? 0.036, 0.022, 0.06);
  const webThickness = clamp(part.thickness ?? WEB_THICKNESS, 0.010, FORK_GAP - 0.004);
  const material = part.material ?? "aluminum";
  const cheekR = (width + 0.006) / 2;
  const forkLen = Math.max(
    Math.min(length * 0.38, length * 0.55),
    Math.min(cheekR + 0.018, length * 0.7),
  );
  const holeR = clamp(width * 0.2, 0.004, 0.006);
  const primitives: PartPrimitive[] = [];

  // Central web with real through-cutouts and a rounded end boss at z=length.
  const webHoleCount = length >= 0.16 ? 3 : length >= 0.105 ? 2 : 1;
  const holes = part.lighteningHoles === false
    ? []
    : webHoles(length, width, forkLen, holeR, webHoleCount);
  primitives.push(
    extrudedPlatePrimitive("xz", webOutline(length, width, 0.01), webThickness, material, [0, 0, 0], {
      holes,
      bevel: Math.min(0.0006, webThickness * 0.18),
    }),
  );

  // Twin fork cheeks at the pivot end.
  const cheekHoleY = forkLen * 0.62;
  const cheekHoleR = Math.min(cheekR * 0.34, 0.0045);
  const cheekHasLightHole = cheekHoleY - cheekHoleR > 0.006 + 0.004 && cheekHoleY + cheekHoleR < forkLen - Math.min(cheekR * 0.55, 0.008) - 0.002;
  const cheekHoles: ExtrudeHole[] = [{ x: 0, y: 0, r: 0.006 }];
  if (cheekHasLightHole) cheekHoles.push({ x: 0, y: cheekHoleY, r: cheekHoleR });
  const cheekOutlinePoints = cheekOutline(forkLen, cheekR);
  for (const side of [-1, 1]) {
    primitives.push(
      extrudedPlatePrimitive("xz", cheekOutlinePoints, CHEEK_THICKNESS, material, [0, side * CHEEK_OFFSET, 0], {
        holes: cheekHoles,
      }),
    );
  }
  // Cross-bolt tying both cheeks and the web together near the fork throat.
  if (cheekHasLightHole) {
    primitives.push(
      cylinderPrimitive(cheekHoleR * 0.72, cheekHoleR * 0.72, CHEEK_OUTER * 2, 16, "steel", [0, 0, cheekHoleY], {
        rotationDeg: [90, 0, 0],
        castShadow: false,
      }),
    );
    for (const side of [-1, 1]) {
      primitives.push(
        hexBoltPrimitive(cheekHoleR * 1.05, 0.0018, "steel", [0, side * (CHEEK_OUTER + 0.0008), cheekHoleY], [90, 0, 0]),
      );
    }
  }
  return primitives;
}

function buildStrut(part: StrutPart): PartPrimitive[] {
  const length = part.length;
  const width = clamp(part.width ?? 0.044, 0.022, 0.08);
  const thickness = clamp(part.thickness ?? WEB_THICKNESS, 0.008, FORK_GAP - 0.004);
  const material = part.material ?? "aluminum";
  const holeR = clamp(width * 0.2, 0.004, 0.006);
  const holes = part.holes === false ? [] : webHoles(length, width, 0.02, holeR, length >= 0.075 ? 2 : 1);
  return [
    extrudedPlatePrimitive("xz", webOutline(length, width, 0), thickness, material, [0, 0, 0], {
      holes,
      bevel: Math.min(0.0006, thickness * 0.18),
    }),
  ];
}

function buildBracket(part: BracketPart): PartPrimitive[] {
  const width = part.width ?? 0.06;
  const height = part.height ?? 0.05;
  const depth = part.depth ?? 0.045;
  const thickness = clamp(part.thickness ?? 0.004, 0.002, Math.min(width, height, depth) * 0.3);
  const material = part.material ?? "aluminum";
  const primitives: PartPrimitive[] = [];
  const baseZ = thickness / 2;
  const baseHoleR = clamp(Math.min(width, depth) * 0.03, 0.0016, 0.0028);
  const inset = Math.min(Math.min(width, depth) * 0.15, 0.014);
  const baseHoles: ExtrudeHole[] = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      baseHoles.push({ x: sx * (width / 2 - inset), y: sy * (depth / 2 - inset), r: baseHoleR });
    }
  }
  primitives.push(
    extrudedPlatePrimitive("xy", roundedRectOutline(width, depth, Math.min(0.004, thickness * 1.2)), thickness, material, [0, 0, baseZ], {
      holes: baseHoles,
    }),
  );
  // Base mounting bolts seated on the top face.
  for (const hole of baseHoles) {
    primitives.push(
      hexBoltPrimitive(baseHoleR * 1.2, 0.0016, "steel", [hole.x, hole.y, thickness + 0.0008]),
    );
  }

  if (part.style === "l") {
    const wallZ0 = thickness * 0.4;
    const wallH = Math.max(height - wallZ0, 0.008);
    const wallOutline = roundedRectOutline(width, wallH, Math.min(0.008, width * 0.1), 0, wallZ0 + wallH / 2);
    const wallHoleR = clamp(Math.min(width, wallH) * 0.07, 0.003, 0.005);
    const wallHoles: ExtrudeHole[] = [-0.24, 0, 0.24].map((fraction) => ({
      x: width * fraction,
      y: wallZ0 + wallH * 0.58,
      r: wallHoleR,
    }));
    primitives.push(
      extrudedPlatePrimitive("xz", wallOutline, thickness, material, [0, -depth / 2 + thickness / 2, 0], {
        holes: wallHoles,
      }),
    );
    for (const sx of [-1, 1]) {
      primitives.push(
        hexBoltPrimitive(0.0022, 0.0016, "steel", [sx * width * 0.32, -depth / 2 - 0.0008, wallZ0 + wallH * 0.82], [90, 0, 0]),
      );
    }
  } else if (part.style === "u") {
    const z0 = thickness * 0.4;
    const earH = Math.max(height - z0, 0.008);
    const topR = Math.min(depth * 0.4, 0.012, earH * 0.45);
    const earOutline = roundedRectOutline(depth, earH, topR, 0, z0 + earH / 2);
    const pivotZ = height - topR;
    const earHoles: ExtrudeHole[] = [{ x: 0, y: pivotZ, r: 0.006 }];
    const lowerHoleZ = z0 + (pivotZ - z0) * 0.42;
    if (pivotZ - z0 > 0.03) earHoles.push({ x: 0, y: lowerHoleZ, r: Math.min(0.0032, topR * 0.35) });
    const earX = width / 2 - thickness / 2;
    for (const side of [-1, 1]) {
      primitives.push(
        extrudedPlatePrimitive("yz", earOutline, thickness, material, [side * earX, 0, 0], {
          holes: earHoles,
        }),
      );
      // Axle bolt + washer on the ear outer face.
      primitives.push(
        cylinderPrimitive(0.0056, 0.0056, 0.0008, 18, "steel", [side * (width / 2 + 0.0004), 0, pivotZ], {
          rotationDeg: [0, 90, 0],
          castShadow: false,
        }),
      );
      primitives.push(
        hexBoltPrimitive(0.0038, 0.0022, "steel", [side * (width / 2 + 0.0018), 0, pivotZ], [0, 90, 0]),
      );
    }
  } else {
    // pan-tilt: central fork-style ears at ±CHEEK_OFFSET cradling the tilt joint.
    const z0 = thickness * 0.4;
    const earDepth = clamp(depth * 0.62, 0.022, 0.036);
    const earH = Math.max(height - z0, 0.012);
    const earR = Math.min(earDepth / 2, 0.013, earH * 0.4);
    const earOutline = roundedRectOutline(earDepth, earH, earR, 0, z0 + earH / 2);
    const pivotZ = height - earR;
    const earHoles: ExtrudeHole[] = [{ x: 0, y: pivotZ, r: 0.006 }];
    const lowerHoleZ = z0 + (pivotZ - z0) * 0.42;
    if (pivotZ - z0 > 0.03) earHoles.push({ x: 0, y: lowerHoleZ, r: Math.min(0.0032, earR * 0.32) });
    for (const side of [-1, 1]) {
      primitives.push(
        extrudedPlatePrimitive("yz", earOutline, CHEEK_THICKNESS, material, [side * CHEEK_OFFSET, 0, 0], {
          holes: earHoles,
        }),
      );
    }
  }
  return primitives;
}

/** Legacy camera part from saved v1 models: rendered as a neutral mechanical head plate (no lens/PCB). */
function buildLegacyCameraHead(part: CameraPart): PartPrimitive[] {
  const width = part.boardWidth ?? 0.032;
  const height = part.boardHeight ?? 0.03;
  const w = width + 0.006;
  const h = height + 0.006;
  const thickness = 0.01;
  const holes: ExtrudeHole[] = [];
  const inset = Math.min(0.006, Math.min(w, h) * 0.18);
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      holes.push({ x: sx * (w / 2 - inset), y: sy * (h / 2 - inset), r: 0.0018 });
    }
  }
  return [
    extrudedPlatePrimitive("xy", roundedRectOutline(w, h, Math.min(0.006, Math.min(w, h) * 0.18)), thickness, "aluminum", [0, 0, thickness / 2], {
      holes,
    }),
  ];
}

function buildGripper(part: GripperPart): PartPrimitive[] {
  const fingerLength = clamp(part.fingerLength ?? 0.055, 0.02, 0.12);
  const bodyW = clamp(part.width ?? 0.066, 0.04, 0.10);
  const opening = clamp(part.opening ?? 0.028, 0.006, 0.06);
  const bodyMaterial = part.material ?? "plastic-dark";
  const jawMaterial: RobotPartMaterial = bodyMaterial === "aluminum" ? "aluminum-dark" : "aluminum";
  const bodyD = clamp(bodyW * 0.46, 0.024, 0.04);
  const bodyH = 0.026;
  const jawT = 0.007;
  const primitives: PartPrimitive[] = [];

  // Wrist clevis fork: cheeks + central neck straddle the parent link's end boss.
  const cheekR = 0.02;
  const forkLen = 0.028;
  const forkHoles: ExtrudeHole[] = [{ x: 0, y: 0, r: 0.006 }];
  for (const side of [-1, 1]) {
    primitives.push(
      extrudedPlatePrimitive("xz", cheekOutline(forkLen, cheekR), CHEEK_THICKNESS, "aluminum", [0, side * CHEEK_OFFSET, 0], {
        holes: forkHoles,
      }),
    );
  }
  primitives.push(
    extrudedPlatePrimitive(
      "xz",
      roundedRectOutline(Math.min(0.03, bodyW * 0.46), 0.024, 0.005, 0, forkLen - 0.01),
      0.016,
      "aluminum-dark",
      [0, 0, 0],
      { bevel: 0.0005 },
    ),
  );

  // Wrist mounting flange.
  const flangeZ = 0.030;
  primitives.push(...discPrimitives(0.026, 0.005, "aluminum-dark", { holes: "boltCircle", zCenter: flangeZ + 0.0025 }));

  // Tool head is mounted rotated 90° about the wrist axis (+Z) relative to the
  // fork: the body is wide along Y and the jaws separate along Y (the pitch
  // axis). Because shoulder/elbow/wrist pitch about Y, the jaws always open
  // horizontally (side to side) regardless of how far the arm is raised.
  const bodyBottom = flangeZ + 0.005;
  const bodyCenterZ = bodyBottom + bodyH / 2;
  primitives.push(
    roundedBoxPrimitive([bodyD, bodyW, bodyH], 0.006, bodyMaterial, [0, 0, bodyCenterZ]),
  );
  for (const side of [-1, 1]) {
    primitives.push(
      roundedBoxPrimitive([bodyD * 0.86, 0.004, bodyH * 0.72], 0.0014, "aluminum-dark", [0, side * (bodyW / 2 + 0.001), bodyCenterZ]),
    );
    primitives.push(
      hexBoltPrimitive(0.0030, 0.0018, "steel", [0, side * (bodyW / 2 + 0.0038), bodyCenterZ], [90, 0, 0]),
    );
  }
  const bodyTop = bodyBottom + bodyH;

  // Two extruded jaws on pivot bolts, opening along Y (profile plane YZ).
  const rBase = 0.0085;
  const rTip = 0.005;
  const pivotZ = bodyTop + 0.006;
  const xPivot = Math.min(bodyW / 2 - 0.0105, opening / 2 + 0.013);
  const xTip = opening / 2 + rTip;
  const tipZ = bodyTop + 0.010 + fingerLength - rTip;
  const jawOutline = taperedCapsuleOutline(xPivot, pivotZ, xTip, tipZ, rBase, rTip, 8);
  const jawHoles: ExtrudeHole[] = [{ x: xPivot, y: pivotZ, r: 0.0032 }];
  for (const side of [-1, 1]) {
    const mirrored: Polygon = jawOutline.map(([x, y]) => [side * x, y]);
    const mirroredHoles = jawHoles.map((hole) => ({ ...hole, x: side * hole.x }));
    primitives.push(
      extrudedPlatePrimitive("yz", mirrored, jawT, jawMaterial, [0, 0, 0], {
        holes: mirroredHoles,
        bevel: 0.0005,
      }),
    );
    // Pivot pin heads on both faces of the jaw.
    for (const face of [-1, 1]) {
      primitives.push(
        hexBoltPrimitive(0.0028, 0.0016, "steel", [face * (jawT / 2 + 0.0008), side * xPivot, pivotZ], [0, 90, 0]),
      );
    }
    // Rubber grip pad on the inner finger tip.
    const padHeight = fingerLength * 0.38;
    const padCenterZ = bodyTop + 0.01 + fingerLength * 0.74;
    primitives.push(
      roundedBoxPrimitive(
        [jawT + 0.001, 0.002, padHeight],
        0.0006,
        "rubber",
        [0, side * (opening / 2 - 0.0009), padCenterZ],
        { castShadow: false },
      ),
    );
  }

  // Central drive pedestal and front (+X) linkage bars from the drive pin to each jaw pivot.
  const pedestalHeight = 0.018;
  const pedestalZ = bodyTop + pedestalHeight / 2;
  const pedestalFront = bodyD * 0.3;
  primitives.push(
    roundedBoxPrimitive([bodyD * 0.6, 0.014, pedestalHeight], 0.003, "aluminum-dark", [0, 0, pedestalZ]),
  );
  const hubZ = bodyTop + 0.016;
  primitives.push(
    cylinderPrimitive(0.0055, 0.0055, 0.003, 24, "steel", [pedestalFront + 0.0015, 0, hubZ], {
      rotationDeg: [0, 90, 0],
    }),
  );
  const barX = jawT / 2 + 0.010;
  for (const side of [-1, 1]) {
    // Pivot boss bridging the jaw plate and the front linkage bar.
    primitives.push(
      cylinderPrimitive(0.0032, 0.0032, 0.0085, 18, "steel", [jawT / 2 + 0.00425, side * xPivot, pivotZ], {
        rotationDeg: [0, 90, 0],
      }),
    );
    const barOutline = taperedCapsuleOutline(0, hubZ, side * xPivot, pivotZ, 0.0036, 0.003, 6);
    primitives.push(
      extrudedPlatePrimitive("yz", barOutline, 0.003, "aluminum-dark", [barX, 0, 0], { bevel: 0.0004 }),
    );
    // Linkage pin caps on the front face of each bar.
    for (const [py, pz] of [[0, hubZ], [side * xPivot, pivotZ]] as const) {
      primitives.push(
        hexBoltPrimitive(0.0022, 0.0016, "steel", [barX + 0.0023, py, pz], [0, 90, 0]),
      );
    }
  }

  return primitives;
}

function buildScrew(part: ScrewPart): PartPrimitive[] {
  const radius = part.radius ?? 0.0022;
  const length = part.length ?? 0.01;
  const material: RobotPartMaterial = part.material === "brass" ? "brass" : "steel";
  return [
    cylinderPrimitive(radius, radius, 0.0014, 14, material, [0, 0, 0.0007]),
    cylinderPrimitive(radius * 0.45, radius * 0.45, length, 10, material, [0, 0, 0.0014 + length / 2]),
  ];
}

function buildStandoff(part: StandoffPart): PartPrimitive[] {
  const length = part.length ?? 0.015;
  const radius = part.radius ?? 0.0025;
  // Wide, short standoffs are mounting feet: when the model omits `material`,
  // infer rubber so omitted details still render as realistic round feet.
  const footLike = radius >= 0.006 && length <= 0.006;
  const material: RobotPartMaterial = part.material ?? (footLike ? "rubber" : "brass");
  const isRubberFoot = material === "rubber";
  return [
    cylinderPrimitive(radius, radius, length, isRubberFoot ? 20 : 6, material, [0, 0, length / 2]),
  ];
}

/** Build the primitive descriptors for one hardware part (in the part's local frame). */
export function buildPart(part: RobotPart): BuiltPart {
  let primitives: PartPrimitive[];
  switch (part.kind) {
    case "plate":
      primitives = buildPlate(part);
      break;
    case "disc":
      primitives = buildDisc(part);
      break;
    case "link":
      primitives = buildLink(part);
      break;
    case "strut":
      primitives = buildStrut(part);
      break;
    case "bracket":
      primitives = buildBracket(part);
      break;
    case "camera":
      primitives = buildLegacyCameraHead(part);
      break;
    case "gripper":
      primitives = buildGripper(part);
      break;
    case "screw":
      primitives = buildScrew(part);
      break;
    case "standoff":
      primitives = buildStandoff(part);
      break;
  }
  return {
    ...(part.origin ? { origin: [...part.origin] as Vec3 } : {}),
    ...(part.rotationDeg ? { rotationDeg: [...part.rotationDeg] as Vec3 } : {}),
    primitives,
  };
}

/**
 * Automatic clevis joint module for pitch/roll joints, in the joint frame
 * (+Z = joint axis, z=0 at the joint origin). It draws the dark bearing drum
 * seated inside the fork gap and the bearing caps + hex bolts on both outer
 * faces of the fork cheeks.
 */
export function buildClevisJointModule(): PartPrimitive[] {
  const primitives: PartPrimitive[] = [
    cylinderPrimitive(JOINT_DRUM_RADIUS, JOINT_DRUM_RADIUS, FORK_GAP - 0.002, 36, "aluminum-black", [0, 0, 0]),
  ];
  for (const side of [-1, 1]) {
    primitives.push(
      torusPrimitive(JOINT_DRUM_RADIUS - 0.0022, 0.0011, "steel", [0, 0, side * 0.0084], { castShadow: false }),
      cylinderPrimitive(JOINT_CAP_RADIUS, JOINT_CAP_RADIUS, 0.0026, 30, "aluminum-dark", [0, 0, side * JOINT_CAP_OFFSET]),
      torusPrimitive(JOINT_CAP_RADIUS - 0.0024, 0.0007, "steel", [0, 0, side * (JOINT_CAP_OFFSET + 0.0012)], {
        castShadow: false,
      }),
      cylinderPrimitive(0.0058, 0.0058, 0.0008, 20, "steel", [0, 0, side * 0.019], { castShadow: false }),
      hexBoltPrimitive(0.0040, 0.0028, "steel", [0, 0, side * 0.0200]),
    );
    for (let i = 0; i < 4; i += 1) {
      const angle = Math.PI / 4 + (i * Math.PI) / 2;
      primitives.push(
        hexBoltPrimitive(
          0.0015,
          0.0016,
          "steel",
          [Math.cos(angle) * 0.0088, Math.sin(angle) * 0.0088, side * 0.0194],
        ),
      );
    }
  }
  return primitives;
}

/**
 * Automatic slewing ring for vertical (yaw) joints without authored disc
 * hardware, in the joint frame (+Z = joint axis). Sits just below the joint
 * plane so the child turntable sits on it.
 */
export function buildSlewingRing(radius = 0.046): PartPrimitive[] {
  const height = 0.006;
  return [
    cylinderPrimitive(radius, radius, height, 48, "aluminum-black", [0, 0, -height / 2]),
    torusPrimitive(radius - 0.0016, 0.0011, "steel", [0, 0, -0.0008], { castShadow: false }),
  ];
}
