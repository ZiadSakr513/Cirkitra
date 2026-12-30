import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

import { buildClevisJointModule, buildPart, buildSlewingRing, type PartPrimitive } from "../lib/robotics/parts.ts";
import type {
  RobotGeometry,
  RobotPart,
  RobotPartMaterial,
  Vec3,
} from "../lib/robotics/schema.ts";

const DEG_TO_RAD = Math.PI / 180;

type MaterialSpec = {
  color: string;
  metalness: number;
  roughness: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  transparent?: boolean;
  opacity?: number;
};

/**
 * Mechanical material palette. Legacy electronics material ids from v1 models
 * are still accepted by the parser but map onto neutral structural materials
 * (no blue servos, green PCBs, lenses or LEDs are ever rendered).
 */
const MATERIAL_SPECS: Record<RobotPartMaterial, MaterialSpec> = {
  aluminum: { color: "#96a1ae", metalness: 0.88, roughness: 0.38 },
  "aluminum-dark": { color: "#3a4350", metalness: 0.82, roughness: 0.44 },
  "aluminum-black": { color: "#1d232b", metalness: 0.8, roughness: 0.46 },
  acrylic: { color: "#8fb4d6", metalness: 0.05, roughness: 0.15, transparent: true, opacity: 0.55, clearcoat: 0.4, clearcoatRoughness: 0.15 },
  "plastic-dark": { color: "#1b2027", metalness: 0.05, roughness: 0.6 },
  "plastic-light": { color: "#d5dbe2", metalness: 0.03, roughness: 0.5 },
  brass: { color: "#b88b45", metalness: 0.92, roughness: 0.3 },
  steel: { color: "#b9c1ca", metalness: 0.92, roughness: 0.27 },
  rubber: { color: "#101419", metalness: 0, roughness: 0.92 },
  // Legacy v1 ids → neutral mechanical materials.
  "servo-blue": { color: "#2c333d", metalness: 0.4, roughness: 0.5 },
  "servo-black": { color: "#252b33", metalness: 0.3, roughness: 0.55 },
  "pcb-green": { color: "#3a424d", metalness: 0.7, roughness: 0.5 },
  "lens-glass": { color: "#1c2128", metalness: 0.3, roughness: 0.4 },
  "led-red": { color: "#8b9099", metalness: 0.8, roughness: 0.35 },
  "led-green": { color: "#8b9099", metalness: 0.8, roughness: 0.35 },
  "led-amber": { color: "#8b9099", metalness: 0.8, roughness: 0.35 },
};

const geometryCache = new Map<string, THREE.BufferGeometry>();
const materialCache = new Map<string, THREE.Material>();
const legacyMaterialCache = new Map<string, THREE.Material>();

function createMaterial(spec: MaterialSpec): THREE.Material {
  const parameters: THREE.MeshStandardMaterialParameters = {
    color: new THREE.Color(spec.color),
    metalness: spec.metalness,
    roughness: spec.roughness,
  };
  if (spec.clearcoat !== undefined || spec.transparent) {
    return new THREE.MeshPhysicalMaterial({
      ...parameters,
      ...(spec.clearcoat !== undefined ? { clearcoat: spec.clearcoat, clearcoatRoughness: spec.clearcoatRoughness ?? 0.2 } : {}),
      ...(spec.transparent ? { transparent: true, opacity: spec.opacity ?? 0.6 } : {}),
    });
  }
  return new THREE.MeshStandardMaterial(parameters);
}

function getMaterial(material: RobotPartMaterial): THREE.Material {
  const cached = materialCache.get(material);
  if (cached) return cached;
  const created = createMaterial(MATERIAL_SPECS[material] ?? MATERIAL_SPECS["aluminum"]);
  created.name = `robot-${material}`;
  materialCache.set(material, created);
  return created;
}

/** Clockwise rounded-rectangle hole polygon in profile coordinates. */
function slotHolePolygon(slot: NonNullable<PartPrimitive["params"]["slots"]>[number]): Array<[number, number]> {
  const hw = slot.width / 2;
  const hh = slot.height / 2;
  const r = Math.max(0.0002, Math.min(slot.r ?? hh, hw, hh));
  const points: Array<[number, number]> = [];
  const corners: Array<[number, number, number, number]> = [
    [slot.x + hw - r, slot.y + hh - r, 90, 0],
    [slot.x + hw - r, slot.y - hh + r, 0, -90],
    [slot.x - hw + r, slot.y - hh + r, -90, -180],
    [slot.x - hw + r, slot.y + hh - r, 180, 90],
  ];
  for (const [cx, cy, startDeg, endDeg] of corners) {
    const segments = 4;
    for (let i = 0; i <= segments; i += 1) {
      const angle = ((startDeg + ((endDeg - startDeg) * i) / segments) * Math.PI) / 180;
      points.push([cx + Math.cos(angle) * r, cy + Math.sin(angle) * r]);
    }
  }
  return points;
}

const PLATE_PLANE_BASES: Record<string, THREE.Matrix4> = {
  xy: new THREE.Matrix4().makeBasis(
    new THREE.Vector3(1, 0, 0),
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(0, 0, 1),
  ),
  xz: new THREE.Matrix4().makeBasis(
    new THREE.Vector3(1, 0, 0),
    new THREE.Vector3(0, 0, 1),
    new THREE.Vector3(0, -1, 0),
  ),
  yz: new THREE.Matrix4().makeBasis(
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(0, 0, 1),
    new THREE.Vector3(1, 0, 0),
  ),
};

function createExtrudedPlateGeometry(params: PartPrimitive["params"]): THREE.BufferGeometry {
  const outline = params.outline ?? [];
  const thickness = Math.max(0.0004, params.thickness ?? 0.004);
  const shape = new THREE.Shape();
  if (outline.length >= 3) {
    shape.moveTo(outline[0][0], outline[0][1]);
    for (let index = 1; index < outline.length; index += 1) {
      shape.lineTo(outline[index][0], outline[index][1]);
    }
    shape.closePath();
  }
  for (const hole of params.holes ?? []) {
    const path = new THREE.Path();
    path.absarc(hole.x, hole.y, Math.max(0.0002, hole.r), 0, Math.PI * 2, true);
    shape.holes.push(path);
  }
  for (const slot of params.slots ?? []) {
    const points = slotHolePolygon(slot);
    if (points.length < 3) continue;
    const path = new THREE.Path();
    path.moveTo(points[0][0], points[0][1]);
    for (let index = 1; index < points.length; index += 1) {
      path.lineTo(points[index][0], points[index][1]);
    }
    path.closePath();
    shape.holes.push(path);
  }
  const bevel = Math.min(params.bevel ?? 0.0005, thickness * 0.24);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: bevel > 0.00005,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: 0,
    bevelSegments: 2,
    curveSegments: 10,
    steps: 1,
  });
  geometry.translate(0, 0, -thickness / 2);
  const basis = PLATE_PLANE_BASES[params.plane ?? "xy"] ?? PLATE_PLANE_BASES.xy;
  geometry.applyMatrix4(basis);
  geometry.computeVertexNormals();
  return geometry;
}

function getGeometry(shape: PartPrimitive["shape"], params: PartPrimitive["params"]): THREE.BufferGeometry {
  const key = `${shape}:${JSON.stringify(params)}`;
  const cached = geometryCache.get(key);
  if (cached) return cached;
  let geometry: THREE.BufferGeometry;
  switch (shape) {
    case "roundedBox": {
      const [width, height, depth] = params.size ?? [0.01, 0.01, 0.01];
      const maxRadius = Math.min(width, height, depth) * 0.45;
      const radius = Math.max(0.00015, Math.min(params.radius ?? 0.001, maxRadius));
      geometry = new RoundedBoxGeometry(width, height, depth, 3, radius);
      break;
    }
    case "cylinder": {
      const radiusTop = params.radiusTop ?? params.radius ?? 0.005;
      const radiusBottom = params.radiusBottom ?? params.radius ?? 0.005;
      geometry = new THREE.CylinderGeometry(radiusTop, radiusBottom, params.height ?? 0.01, params.segments ?? 24, 1);
      // Model convention: cylinders are aligned with local +Z.
      geometry.rotateX(Math.PI / 2);
      break;
    }
    case "sphere": {
      const segments = params.segments ?? 24;
      geometry = new THREE.SphereGeometry(params.radius ?? 0.01, segments, Math.max(10, Math.floor(segments * 0.66)));
      break;
    }
    case "torus": {
      geometry = new THREE.TorusGeometry(
        params.radius ?? 0.01,
        params.tube ?? 0.001,
        params.radialSegments ?? 12,
        params.tubularSegments ?? 32,
      );
      break;
    }
    case "lathe": {
      const points = (params.points ?? []).map(([radius, height]) => new THREE.Vector2(radius, height));
      geometry = new THREE.LatheGeometry(points, params.segments ?? 28);
      geometry.rotateX(Math.PI / 2);
      break;
    }
    case "extrudedPlate": {
      geometry = createExtrudedPlateGeometry(params);
      break;
    }
  }
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometryCache.set(key, geometry);
  return geometry;
}

export function createPrimitiveMesh(primitive: PartPrimitive): THREE.Mesh {
  const geometry = getGeometry(primitive.shape, primitive.params);
  const material = getMaterial(primitive.material);
  const mesh = new THREE.Mesh(geometry, material);
  if (primitive.position) {
    const [x, y, z] = primitive.position;
    mesh.position.set(x, y, z);
  }
  if (primitive.rotationDeg) {
    const [rx, ry, rz] = primitive.rotationDeg;
    mesh.rotation.set(rx * DEG_TO_RAD, ry * DEG_TO_RAD, rz * DEG_TO_RAD);
  }
  mesh.castShadow = primitive.castShadow !== false;
  mesh.receiveShadow = primitive.receiveShadow !== false;
  return mesh;
}

function normalizedAxis(axis: Vec3): THREE.Vector3 {
  const vector = new THREE.Vector3(axis[0], axis[1], axis[2]);
  if (vector.lengthSq() < 1e-12) return new THREE.Vector3(0, 0, 1);
  return vector.normalize();
}

function axisQuaternion(axis: Vec3): THREE.Quaternion {
  return new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normalizedAxis(axis));
}

/** Build a link hardware part (origin/rotation applied on the part group). */
export function createPartGroup(part: RobotPart): THREE.Group {
  const built = buildPart(part);
  const group = new THREE.Group();
  if (built.origin) group.position.set(built.origin[0], built.origin[1], built.origin[2]);
  if (built.rotationDeg) {
    group.rotation.set(
      built.rotationDeg[0] * DEG_TO_RAD,
      built.rotationDeg[1] * DEG_TO_RAD,
      built.rotationDeg[2] * DEG_TO_RAD,
    );
  }
  for (const primitive of built.primitives) group.add(createPrimitiveMesh(primitive));
  return group;
}

/** Automatic mechanical clevis joint (drum + bearing caps + hex bolts), +Z = joint axis. */
export function createClevisJointGroup(axis: Vec3): THREE.Group {
  const group = new THREE.Group();
  group.quaternion.copy(axisQuaternion(axis));
  for (const primitive of buildClevisJointModule()) group.add(createPrimitiveMesh(primitive));
  return group;
}

/** Automatic slewing ring for vertical joints without authored disc hardware, +Z = joint axis. */
export function createSlewingRingGroup(axis: Vec3, radius?: number): THREE.Group {
  const group = new THREE.Group();
  group.quaternion.copy(axisQuaternion(axis));
  for (const primitive of buildSlewingRing(radius)) group.add(createPrimitiveMesh(primitive));
  return group;
}

function getLegacyGeometry(def: RobotGeometry): THREE.BufferGeometry {
  const key = `legacy:${JSON.stringify(def)}`;
  const cached = geometryCache.get(key);
  if (cached) return cached;
  let geometry: THREE.BufferGeometry;
  if (def.kind === "box") {
    const maxRadius = Math.min(def.size[0], def.size[1], def.size[2]) * 0.1;
    geometry = new RoundedBoxGeometry(
      def.size[0],
      def.size[1],
      def.size[2],
      2,
      Math.max(0.0005, Math.min(0.006, maxRadius)),
    );
  } else if (def.kind === "cylinder") {
    geometry = new THREE.CylinderGeometry(def.radius, def.radius, def.height, 28, 1);
    geometry.rotateX(Math.PI / 2);
  } else {
    geometry = new THREE.SphereGeometry(def.radius, 28, 18);
  }
  geometryCache.set(key, geometry);
  return geometry;
}

/** Fallback renderer for legacy geometry-only robotics models. */
export function createLegacyGeometryGroup(
  geometries: readonly RobotGeometry[],
  fallbackColor: string,
): THREE.Group {
  const group = new THREE.Group();
  for (const def of geometries) {
    const colorHex = def.color ?? fallbackColor;
    let material = legacyMaterialCache.get(colorHex);
    if (!material) {
      material = new THREE.MeshStandardMaterial({
        color: new THREE.Color(colorHex),
        metalness: 0.35,
        roughness: 0.38,
      });
      legacyMaterialCache.set(colorHex, material);
    }
    const mesh = new THREE.Mesh(getLegacyGeometry(def), material);
    const origin = def.origin ?? [0, 0, 0];
    mesh.position.set(origin[0], origin[1], origin[2]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

/** Dispose shared robot geometry/material caches (called when the viewport unmounts). */
export function disposeRobotPartCaches() {
  for (const geometry of geometryCache.values()) geometry.dispose();
  geometryCache.clear();
  for (const material of materialCache.values()) material.dispose();
  materialCache.clear();
  for (const material of legacyMaterialCache.values()) material.dispose();
  legacyMaterialCache.clear();
}
