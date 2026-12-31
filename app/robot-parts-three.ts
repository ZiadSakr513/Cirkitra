import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

import type { MaterialId } from "../lib/robotics/materials.ts";
import { decodeMeshPositions, type RobotMeshAsset } from "../lib/robotics/mesh.ts";
import {
  PART_DEFAULTS,
  defaultPartMaterial,
  partTransform,
  resolveGripperDimensions,
} from "../lib/robotics/parts.ts";
import type { RobotPart, Vec3 } from "../lib/robotics/schema.ts";

const geometryCache = new Map<string, THREE.BufferGeometry>();
const materialCache = new Map<MaterialId, THREE.MeshStandardMaterial>();
const hardwareMaterialCache = new Map<string, THREE.MeshStandardMaterial>();

function numKey(value: number): string {
  return value.toFixed(6);
}

function cachedGeometry(key: string, create: () => THREE.BufferGeometry): THREE.BufferGeometry {
  const existing = geometryCache.get(key);
  if (existing) return existing;
  const geometry = create();
  geometryCache.set(key, geometry);
  return geometry;
}

function partMaterial(material: MaterialId): THREE.MeshStandardMaterial {
  const existing = materialCache.get(material);
  if (existing) return existing;
  const specs: Record<MaterialId, THREE.MeshStandardMaterialParameters> = {
    aluminum: { color: 0xa9b4c0, metalness: 0.82, roughness: 0.3 },
    plastic: { color: 0x2c3742, metalness: 0.15, roughness: 0.58 },
    acrylic: { color: 0x56758c, metalness: 0.24, roughness: 0.26 },
    brass: { color: 0xc7a34a, metalness: 0.85, roughness: 0.28 },
    steel: { color: 0xcbd4de, metalness: 0.9, roughness: 0.22 },
    rubber: { color: 0x181d23, metalness: 0.04, roughness: 0.94 },
  };
  const materialInstance = new THREE.MeshStandardMaterial(specs[material]);
  materialCache.set(material, materialInstance);
  return materialInstance;
}

function hardwareMaterial(kind: "darkMetal" | "darkBearing" | "hubSteel"): THREE.MeshStandardMaterial {
  const existing = hardwareMaterialCache.get(kind);
  if (existing) return existing;
  const specs: Record<typeof kind, THREE.MeshStandardMaterialParameters> = {
    darkMetal: { color: 0x384654, metalness: 0.72, roughness: 0.38 },
    darkBearing: { color: 0x1a222c, metalness: 0.7, roughness: 0.32 },
    hubSteel: { color: 0xc6d0da, metalness: 0.92, roughness: 0.2 },
  };
  const materialInstance = new THREE.MeshStandardMaterial(specs[kind]);
  hardwareMaterialCache.set(kind, materialInstance);
  return materialInstance;
}

function attachMesh(
  parent: THREE.Object3D,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  position?: [number, number, number],
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  if (position) mesh.position.set(position[0], position[1], position[2]);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function roundedBoxGeometry(width: number, height: number, depth: number, radius = 0.002): THREE.BufferGeometry {
  const safeRadius = Math.max(0.0002, Math.min(radius, width * 0.24, height * 0.24, depth * 0.24));
  const key = `rbox:${numKey(width)}:${numKey(height)}:${numKey(depth)}:${numKey(safeRadius)}`;
  return cachedGeometry(key, () => new RoundedBoxGeometry(width, height, depth, 3, safeRadius));
}

function cylinderZGeometry(
  radius: number,
  height: number,
  segments = 32,
  radiusTop = radius,
): THREE.BufferGeometry {
  const key = `cyl-z:${numKey(radius)}:${numKey(radiusTop)}:${numKey(height)}:${segments}`;
  return cachedGeometry(key, () => {
    const geometry = new THREE.CylinderGeometry(radiusTop, radius, height, segments);
    geometry.rotateX(Math.PI / 2);
    return geometry;
  });
}

function holePath(cx: number, cy: number, radius: number): THREE.Path {
  const path = new THREE.Path();
  path.absarc(cx, cy, radius, 0, Math.PI * 2, true);
  return path;
}

function roundedRectHolePath(cx: number, cy: number, width: number, height: number, radius: number): THREE.Path {
  const path = new THREE.Path();
  const x0 = cx - width / 2;
  const y0 = cy - height / 2;
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  if (r <= 1e-9) {
    path.moveTo(x0, y0);
    path.lineTo(x0 + width, y0);
    path.lineTo(x0 + width, y0 + height);
    path.lineTo(x0, y0 + height);
    path.closePath();
    return path;
  }
  path.moveTo(x0 + r, y0);
  path.lineTo(x0 + width - r, y0);
  path.quadraticCurveTo(x0 + width, y0, x0 + width, y0 + r);
  path.lineTo(x0 + width, y0 + height - r);
  path.quadraticCurveTo(x0 + width, y0 + height, x0 + width - r, y0 + height);
  path.lineTo(x0 + r, y0 + height);
  path.quadraticCurveTo(x0, y0 + height, x0, y0 + height - r);
  path.lineTo(x0, y0 + r);
  path.quadraticCurveTo(x0, y0, x0 + r, y0);
  return path;
}

function plateGeometry(part: Extract<RobotPart, { kind: "plate" }>): THREE.BufferGeometry {
  const [sx, sy, sz] = part.size;
  const cornerRadius = Math.min(
    Math.max(part.cornerRadius ?? PART_DEFAULTS.plate.cornerRadius, 0),
    Math.min(sx, sy) / 2,
  );
  const holes = part.holes ?? PART_DEFAULTS.plate.holes;
  const key = `plate:${numKey(sx)}:${numKey(sy)}:${numKey(sz)}:${numKey(cornerRadius)}:${holes}`;
  return cachedGeometry(key, () => {
    const shape = new THREE.Shape();
    const r = cornerRadius;
    if (r <= 1e-7) {
      shape.moveTo(-sx / 2, -sy / 2);
      shape.lineTo(sx / 2, -sy / 2);
      shape.lineTo(sx / 2, sy / 2);
      shape.lineTo(-sx / 2, sy / 2);
      shape.closePath();
    } else {
      shape.moveTo(-sx / 2 + r, -sy / 2);
      shape.lineTo(sx / 2 - r, -sy / 2);
      shape.quadraticCurveTo(sx / 2, -sy / 2, sx / 2, -sy / 2 + r);
      shape.lineTo(sx / 2, sy / 2 - r);
      shape.quadraticCurveTo(sx / 2, sy / 2, sx / 2 - r, sy / 2);
      shape.lineTo(-sx / 2 + r, sy / 2);
      shape.quadraticCurveTo(-sx / 2, sy / 2, -sx / 2, sy / 2 - r);
      shape.lineTo(-sx / 2, -sy / 2 + r);
      shape.quadraticCurveTo(-sx / 2, -sy / 2, -sx / 2 + r, -sy / 2);
      shape.closePath();
    }
    const minDim = Math.min(sx, sy);
    const margin = Math.min(sx, sy) * 0.14;
    if (holes === "corners") {
      const holeR = Math.max(0.0012, Math.min(0.0034, minDim * 0.04));
      const hx = Math.max(sx / 2 - margin, holeR * 1.5 + 1e-4);
      const hy = Math.max(sy / 2 - margin, holeR * 1.5 + 1e-4);
      for (const cx of [-hx, hx]) {
        for (const cy of [-hy, hy]) shape.holes.push(holePath(cx, cy, holeR));
      }
    } else if (holes === "grid") {
      const columns = sx >= sy ? 3 : 2;
      const rows = sx >= sy ? 2 : 3;
      const holeR = Math.max(0.0011, Math.min(0.003, minDim * 0.032));
      const spanX = Math.max(0, sx - 2 * margin);
      const spanY = Math.max(0, sy - 2 * margin);
      for (let col = 0; col < columns; col += 1) {
        for (let row = 0; row < rows; row += 1) {
          const cx = -spanX / 2 + (spanX * col) / (columns - 1);
          const cy = -spanY / 2 + (spanY * row) / (rows - 1);
          shape.holes.push(holePath(cx, cy, holeR));
        }
      }
    } else if (holes === "slot") {
      const alongX = sx >= sy;
      const span = alongX ? Math.max(0.004, sx - 2 * margin) : Math.max(0.004, sy - 2 * margin);
      const thickness = Math.max(0.002, minDim * 0.22);
      if (alongX) shape.holes.push(roundedRectHolePath(0, 0, span, thickness, thickness / 2));
      else shape.holes.push(roundedRectHolePath(0, 0, thickness, span, thickness / 2));
    }
    const bevel = Math.max(0.0002, Math.min(0.0006, sz * 0.16));
    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth: sz,
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelSegments: 2,
      curveSegments: 20,
    });
    geometry.translate(0, 0, -sz / 2);
    return geometry;
  });
}

function discGeometry(part: Extract<RobotPart, { kind: "disc" }>): THREE.BufferGeometry {
  const radius = part.radius;
  const thickness = part.thickness ?? PART_DEFAULTS.disc.thickness;
  const teeth = part.teeth ?? PART_DEFAULTS.disc.teeth;
  const holes = part.holes ?? PART_DEFAULTS.disc.holes;
  const key = `disc:${numKey(radius)}:${numKey(thickness)}:${teeth ? 1 : 0}:${holes}`;
  return cachedGeometry(key, () => {
    const shape = new THREE.Shape();
    if (teeth) {
      const teethCount = Math.max(12, Math.min(56, Math.round((2 * Math.PI * radius) / 0.009)));
      const count = teethCount % 2 === 0 ? teethCount : teethCount + 1;
      const toothDepth = Math.max(0.0015, Math.min(0.0035, radius * 0.1));
      const rootRadius = Math.max(radius * 0.5, radius - toothDepth);
      const step = (Math.PI * 2) / count;
      for (let index = 0; index < count; index += 1) {
        const angle = index * step;
        const outerA = angle;
        const outerB = angle + step * 0.5;
        const innerA = angle + step * 0.58;
        const innerB = angle + step * 0.92;
        const points: Array<[number, number]> = [
          [Math.cos(outerA) * radius, Math.sin(outerA) * radius],
          [Math.cos(outerB) * radius, Math.sin(outerB) * radius],
          [Math.cos(innerA) * rootRadius, Math.sin(innerA) * rootRadius],
          [Math.cos(innerB) * rootRadius, Math.sin(innerB) * rootRadius],
        ];
        if (index === 0) shape.moveTo(points[0][0], points[0][1]);
        else shape.lineTo(points[0][0], points[0][1]);
        shape.lineTo(points[1][0], points[1][1]);
        shape.lineTo(points[2][0], points[2][1]);
        shape.lineTo(points[3][0], points[3][1]);
      }
      shape.closePath();
    } else {
      shape.absarc(0, 0, radius, 0, Math.PI * 2, false);
    }
    if (holes !== "none") {
      shape.holes.push(holePath(0, 0, Math.max(0.002, radius * 0.26)));
      if (holes === "boltCircle") {
        const count = 6;
        const boltRadius = radius * 0.64;
        const holeRadius = Math.max(0.0015, radius * 0.085);
        for (let index = 0; index < count; index += 1) {
          const angle = (index * Math.PI * 2) / count;
          shape.holes.push(holePath(Math.cos(angle) * boltRadius, Math.sin(angle) * boltRadius, holeRadius));
        }
      }
    }
    const bevel = Math.max(0.0002, Math.min(0.0005, thickness * 0.15));
    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth: thickness,
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelSegments: 2,
      curveSegments: 20,
    });
    geometry.translate(0, 0, -thickness / 2);
    return geometry;
  });
}

function linkGeometry(part: Extract<RobotPart, { kind: "link" }>): THREE.BufferGeometry {
  const length = part.length;
  const width = part.width ?? PART_DEFAULTS.link.width;
  const thickness = part.thickness ?? PART_DEFAULTS.link.thickness;
  const lighteningHoles = part.lighteningHoles ?? PART_DEFAULTS.link.lighteningHoles;
  const key = `link:${numKey(length)}:${numKey(width)}:${numKey(thickness)}:${lighteningHoles ? 1 : 0}`;
  return cachedGeometry(key, () => {
    const radius = Math.min(width / 2, length * 0.24);
    const shape = new THREE.Shape();
    const x0 = -width / 2;
    const y0 = 0;
    shape.moveTo(x0 + radius, y0);
    shape.lineTo(x0 + width - radius, y0);
    shape.quadraticCurveTo(x0 + width, y0, x0 + width, y0 + radius);
    shape.lineTo(x0 + width, length - radius);
    shape.quadraticCurveTo(x0 + width, length, x0 + width - radius, length);
    shape.lineTo(x0 + radius, length);
    shape.quadraticCurveTo(x0, length, x0, length - radius);
    shape.lineTo(x0, y0 + radius);
    shape.quadraticCurveTo(x0, y0, x0 + radius, y0);
    shape.closePath();
    if (lighteningHoles && length > 0.055) {
      const holeRadius = Math.max(0.0015, Math.min(width * 0.2, 0.0042));
      const fractions = length > 0.095 ? [0.28, 0.52, 0.76] : [0.33, 0.67];
      for (const fraction of fractions) {
        shape.holes.push(holePath(0, length * fraction, holeRadius));
      }
    }
    const bevel = Math.max(0.00015, Math.min(0.0005, thickness * 0.15));
    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth: thickness,
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelSegments: 2,
      curveSegments: 16,
    });
    geometry.translate(0, 0, -thickness / 2);
    const mapping = new THREE.Matrix4().set(
      1, 0, 0, 0,
      0, 0, 1, 0,
      0, 1, 0, 0,
      0, 0, 0, 1,
    );
    geometry.applyMatrix4(mapping);
    return geometry;
  });
}

function linkHubRadius(part: Extract<RobotPart, { kind: "link" }>): number {
  const width = part.width ?? PART_DEFAULTS.link.width;
  return Math.min(width * 0.62, part.length * 0.3);
}

/** A link beam with circular bearing hubs at both pivot ends (z=0 and z=length). */
function createLinkLocalGroup(part: Extract<RobotPart, { kind: "link" }>): THREE.Group {
  const group = new THREE.Group();
  const material = partMaterial(defaultPartMaterial(part));
  attachMesh(group, linkGeometry(part), material);

  const thickness = part.thickness ?? PART_DEFAULTS.link.thickness;
  const width = part.width ?? PART_DEFAULTS.link.width;
  const bossRadius = linkHubRadius(part);
  const bossThickness = thickness * 1.42;
  // Keep the hub visually meaningful but avoid oversized wheels on tiny links.
  if (part.length < 0.035 || bossRadius > width * 0.7) return group;
  const hubGeometry = cachedGeometry(
    `link-hub:${numKey(bossRadius)}:${numKey(bossThickness)}`,
    () => new THREE.CylinderGeometry(bossRadius, bossRadius, bossThickness, 40),
  );
  const capRadius = bossRadius * 0.44;
  const capGeometry = cachedGeometry(
    `link-hub-cap:${numKey(capRadius)}`,
    () => new THREE.CylinderGeometry(capRadius, capRadius, 0.0022, 28),
  );
  const pinGeometry = cachedGeometry(
    `link-hub-pin:${numKey(bossRadius * 0.16)}`,
    () => new THREE.CylinderGeometry(bossRadius * 0.16, bossRadius * 0.16, 0.0032, 20),
  );
  const steel = hardwareMaterial("hubSteel");
  const bearing = hardwareMaterial("darkBearing");
  for (const z of [0, part.length]) {
    attachMesh(group, hubGeometry, material, [0, 0, z]);
    for (const side of [-1, 1]) {
      const y = side * (bossThickness / 2 + 0.0008);
      attachMesh(group, capGeometry, steel, [0, y, z]);
      attachMesh(group, pinGeometry, bearing, [0, side * (bossThickness / 2 + 0.0019), z]);
    }
  }
  return group;
}

function createBracketLocalGroup(part: Extract<RobotPart, { kind: "bracket" }>): THREE.Group {
  const width = part.width ?? PART_DEFAULTS.bracket.width;
  const height = part.height ?? PART_DEFAULTS.bracket.height;
  const depth = part.depth ?? PART_DEFAULTS.bracket.depth;
  const thickness = Math.min(part.thickness ?? PART_DEFAULTS.bracket.thickness, width / 2, height / 2, depth / 2);
  const material = partMaterial(defaultPartMaterial(part));
  const group = new THREE.Group();
  const edgeRadius = Math.min(thickness * 0.4, 0.0018);

  if (part.style === "l") {
    attachMesh(group, roundedBoxGeometry(width, depth, thickness, edgeRadius), material, [0, 0, -height / 2 + thickness / 2]);
    attachMesh(group, roundedBoxGeometry(width, thickness, height - thickness, edgeRadius), material, [0, depth / 2 - thickness / 2, thickness / 2]);
  } else if (part.style === "u") {
    attachMesh(group, roundedBoxGeometry(width, depth, thickness, edgeRadius), material, [0, 0, -height / 2 + thickness / 2]);
    for (const sign of [-1, 1]) {
      attachMesh(
        group,
        roundedBoxGeometry(thickness, depth, height - thickness, edgeRadius),
        material,
        [sign * (width / 2 - thickness / 2), 0, thickness / 2],
      );
    }
  } else {
    // pan-tilt: base plate + two ears along X for a pitch pivot
    attachMesh(group, roundedBoxGeometry(width, depth, thickness, edgeRadius), material, [0, 0, -height / 2 + thickness / 2]);
    for (const sign of [-1, 1]) {
      attachMesh(
        group,
        roundedBoxGeometry(thickness, depth * 0.82, height - thickness, edgeRadius),
        material,
        [sign * (width / 2 - thickness / 2), 0, thickness / 2],
      );
    }
  }
  return group;
}

function createGripperLocalGroup(part: Extract<RobotPart, { kind: "gripper" }>): THREE.Group {
  const dims = resolveGripperDimensions(part);
  const bodyMaterial = partMaterial(defaultPartMaterial(part));
  const jawMaterial = partMaterial("aluminum");
  const padMaterial = partMaterial("rubber");
  const group = new THREE.Group();

  // Wrist flange and collar at z=0.
  attachMesh(group, cylinderZGeometry(0.021, 0.006, 36), partMaterial("aluminum"), [0, 0, 0.003]);
  attachMesh(group, cylinderZGeometry(0.0175, 0.009, 32), hardwareMaterial("darkMetal"), [0, 0, 0.008]);

  // Palm body.
  attachMesh(
    group,
    roundedBoxGeometry(dims.palmX, dims.width, dims.palmLength, Math.min(0.004, dims.width * 0.08)),
    bodyMaterial,
    [0, 0, dims.palmLength / 2],
  );
  // Front drive cover.
  attachMesh(
    group,
    roundedBoxGeometry(dims.palmX * 0.76, dims.width * 0.46, dims.palmLength * 0.34, 0.002),
    hardwareMaterial("darkMetal"),
    [0, 0, dims.palmLength * 0.86],
  );

  // Jaws, rubber pads, and pivot pins. Each jaw lives in its own group so
  // actuated grippers can slide both jaws along +/-Y while fixed grippers stay put.
  const jawZ = dims.palmLength + dims.jawLength / 2;
  const padThickness = Math.min(0.0028, dims.jawThickness * 0.3);
  const closedCenterY = dims.jawThickness / 2 + 0.0008;
  const openCenterY = Math.max(dims.jawCenterY, closedCenterY + 0.004);
  const restCenterY = part.actuator ? openCenterY : dims.jawCenterY;
  const jawWidthGeom = roundedBoxGeometry(
    dims.jawWidthX,
    dims.jawThickness,
    dims.jawLength,
    Math.min(0.0022, dims.jawThickness * 0.28),
  );
  const padGeom = roundedBoxGeometry(
    dims.jawWidthX * 0.7,
    padThickness,
    dims.jawLength * 0.56,
    0.0006,
  );
  const pinGeometry = cachedGeometry(
    `pin-y:${numKey(dims.jawWidthX)}`,
    () => new THREE.CylinderGeometry(0.0042, 0.0042, dims.jawWidthX * 1.12, 20),
  );
  const jawGroups = new Map<number, THREE.Group>();
  for (const sign of [-1, 1]) {
    const jaw = new THREE.Group();
    attachMesh(jaw, jawWidthGeom, jawMaterial, [0, 0, jawZ]);
    const padY = -sign * (dims.jawThickness / 2 + padThickness / 2);
    attachMesh(jaw, padGeom, padMaterial, [0, padY, dims.palmLength + dims.jawLength * 0.58]);
    attachMesh(jaw, pinGeometry, hardwareMaterial("hubSteel"), [0, 0, dims.palmLength + dims.jawLength * 0.14]);
    jaw.position.y = sign * restCenterY;
    group.add(jaw);
    jawGroups.set(sign, jaw);
  }
  group.userData.gripperJaws = {
    left: jawGroups.get(-1)!,
    right: jawGroups.get(1)!,
    closedCenterY,
    openCenterY,
  };
  return group;
}

function createFastenerLocalGroup(part: Extract<RobotPart, { kind: "fastener" }>): THREE.Group {
  const defaults = PART_DEFAULTS.fastener[part.style];
  const length = part.length ?? defaults.length;
  const radius = part.radius ?? defaults.radius;
  const material = partMaterial(defaultPartMaterial(part));
  const group = new THREE.Group();

  if (part.style === "foot") {
    attachMesh(group, cylinderZGeometry(radius, length, 32, radius * 0.94), material, [0, 0, 0]);
  } else if (part.style === "standoff") {
    attachMesh(group, cylinderZGeometry(radius, length, 6), material, [0, 0, 0]);
  } else {
    // screw: shank + hex/pan head
    const shankRadius = Math.max(0.0008, radius * 0.62);
    attachMesh(group, cylinderZGeometry(shankRadius, length * 0.72, 18), material, [0, 0, -length * 0.12]);
    const headRadius = radius * 1.55;
    attachMesh(group, cylinderZGeometry(headRadius, length * 0.3, 6), material, [0, 0, length * 0.34]);
  }
  return group;
}

function createWheelLocalGroup(part: Extract<RobotPart, { kind: "wheel" }>): THREE.Group {
  const width = part.width ?? PART_DEFAULTS.wheel.width;
  const hubStyle = part.hub ?? PART_DEFAULTS.wheel.hub;
  const tread = part.tread ?? PART_DEFAULTS.wheel.tread;
  const group = new THREE.Group();
  const rubber = partMaterial("rubber");
  const rim = partMaterial(defaultPartMaterial(part));
  const steel = hardwareMaterial("hubSteel");
  const bearing = hardwareMaterial("darkBearing");
  attachMesh(group, cylinderZGeometry(part.radius, width, 40), rubber);
  if (tread === "offroad") {
    const lugRadius = part.radius * 1.045;
    const lugs = Math.max(8, Math.min(20, Math.round((Math.PI * 2 * part.radius) / 0.018)));
    const lugGeometry = cachedGeometry(
      `wheel-lug:${numKey(part.radius)}:${numKey(width)}`,
      () => new THREE.BoxGeometry(part.radius * 0.16, width * 0.72, part.radius * 0.1),
    );
    for (let index = 0; index < lugs; index += 1) {
      const angle = (index / lugs) * Math.PI * 2;
      const lug = attachMesh(group, lugGeometry, rubber, [
        Math.cos(angle) * lugRadius,
        Math.sin(angle) * lugRadius,
        0,
      ]);
      lug.rotation.z = angle + Math.PI / 2;
    }
  }
  attachMesh(group, cylinderZGeometry(part.radius * 0.62, width * 1.02, 32), rim);
  if (hubStyle === "standard") {
    attachMesh(group, cylinderZGeometry(part.radius * 0.34, width * 1.08, 24), steel);
    for (const side of [-1, 1]) {
      attachMesh(group, cylinderZGeometry(part.radius * 0.14, width * 1.12, 18), bearing, [0, 0, side * width * 0.02]);
    }
  }
  return group;
}

function createRodLocalGroup(part: Extract<RobotPart, { kind: "rod" }>): THREE.Group {
  const radius = part.radius ?? PART_DEFAULTS.rod.radius;
  const group = new THREE.Group();
  attachMesh(group, cylinderZGeometry(radius, part.length, 24), partMaterial(defaultPartMaterial(part)), [0, 0, part.length / 2]);
  attachMesh(group, cylinderZGeometry(radius * 1.18, Math.min(radius * 1.2, part.length * 0.08), 24), hardwareMaterial("hubSteel"), [0, 0, 0]);
  attachMesh(group, cylinderZGeometry(radius * 1.18, Math.min(radius * 1.2, part.length * 0.08), 24), hardwareMaterial("hubSteel"), [0, 0, part.length]);
  return group;
}

function createRailLocalGroup(part: Extract<RobotPart, { kind: "rail" }>): THREE.Group {
  const width = part.width ?? PART_DEFAULTS.rail.width;
  const height = part.height ?? PART_DEFAULTS.rail.height;
  const group = new THREE.Group();
  const material = partMaterial(defaultPartMaterial(part));
  attachMesh(group, roundedBoxGeometry(width, height, part.length, Math.min(width, height) * 0.18), material, [0, 0, part.length / 2]);
  attachMesh(
    group,
    roundedBoxGeometry(width * 0.36, height * 0.18, Math.max(part.length * 0.94, 0.001), 0.0005),
    hardwareMaterial("darkMetal"),
    [0, height * 0.5, part.length / 2],
  );
  return group;
}

function createMeshLocalGroup(
  part: Extract<RobotPart, { kind: "mesh" }>,
  asset: RobotMeshAsset | undefined,
): THREE.Group {
  const group = new THREE.Group();
  if (!asset) {
    attachMesh(
      group,
      roundedBoxGeometry(part.proxySize[0], part.proxySize[1], part.proxySize[2], Math.min(0.004, Math.min(...part.proxySize) * 0.15)),
      partMaterial(defaultPartMaterial(part)),
      part.proxyCenter ?? [0, 0, 0],
    );
    return group;
  }
  const source = decodeMeshPositions(asset);
  const scale = part.scale ?? 1;
  const positions = new Float32Array(source.length);
  for (let i = 0; i < source.length; i += 1) positions[i] = source[i]! * scale;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  const mesh = new THREE.Mesh(geometry, partMaterial(defaultPartMaterial(part)));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return group;
}

/**
 * Create a local-space Three.js group for one mechanical part descriptor.
 * The returned group is already positioned/rotated in the link frame.
 */
export function createPartGroup(part: RobotPart, options?: { meshAssets?: Record<string, RobotMeshAsset> }): THREE.Group {
  const outer = new THREE.Group();
  outer.name = `part-${part.kind}`;
  const transform = partTransform(part);
  outer.position.set(transform.translation[0], transform.translation[1], transform.translation[2]);
  outer.quaternion.set(
    transform.quaternion[1],
    transform.quaternion[2],
    transform.quaternion[3],
    transform.quaternion[0],
  );

  const material = partMaterial(defaultPartMaterial(part));
  let local: THREE.Group;
  if (part.kind === "plate") {
    local = new THREE.Group();
    attachMesh(local, plateGeometry(part), material);
  } else if (part.kind === "disc") {
    local = new THREE.Group();
    attachMesh(local, discGeometry(part), material);
  } else if (part.kind === "link") {
    local = createLinkLocalGroup(part);
  } else if (part.kind === "bracket") {
    local = createBracketLocalGroup(part);
  } else if (part.kind === "gripper") {
    local = createGripperLocalGroup(part);
    if (local.userData.gripperJaws) outer.userData.gripperJaws = local.userData.gripperJaws;
  } else if (part.kind === "wheel") {
    local = createWheelLocalGroup(part);
  } else if (part.kind === "rod") {
    local = createRodLocalGroup(part);
  } else if (part.kind === "rail") {
    local = createRailLocalGroup(part);
  } else if (part.kind === "mesh") {
    local = createMeshLocalGroup(part, options?.meshAssets?.[part.assetId]);
  } else {
    local = createFastenerLocalGroup(part);
  }
  outer.add(local);
  return outer;
}

export type JointHardwareStyle = "clevis" | "slewing";

/**
 * Procedural joint hardware aligned so its local +Z axis matches the joint
 * axis. The caller positions it at joint.origin in the parent link frame.
 */
export function createJointHardwareGroup(axis: Vec3, style: JointHardwareStyle): THREE.Group {
  const group = new THREE.Group();
  group.name = `joint-hardware-${style}`;
  const length = Math.hypot(axis[0], axis[1], axis[2]);
  const normalized = length > 0 ? new THREE.Vector3(axis[0] / length, axis[1] / length, axis[2] / length) : new THREE.Vector3(0, 0, 1);
  group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normalized);

  const darkMetal = hardwareMaterial("darkMetal");
  const darkBearing = hardwareMaterial("darkBearing");
  const steel = hardwareMaterial("hubSteel");

  if (style === "slewing") {
    const ring = cachedGeometry("hw:slewing-ring", () => new THREE.TorusGeometry(0.027, 0.004, 12, 48));
    attachMesh(group, ring, steel);
    const inner = cachedGeometry("hw:slewing-inner", () => new THREE.CylinderGeometry(0.021, 0.021, 0.006, 32).rotateX(Math.PI / 2));
    attachMesh(group, inner, darkBearing);
    const boltGeometry = cachedGeometry("hw:slewing-bolt", () => new THREE.CylinderGeometry(0.0032, 0.0032, 0.004, 6).rotateX(Math.PI / 2));
    for (let index = 0; index < 6; index += 1) {
      const angle = (index * Math.PI * 2) / 6;
      attachMesh(group, boltGeometry, steel, [Math.cos(angle) * 0.027, Math.sin(angle) * 0.027, 0.004]);
    }
    return group;
  }

  const drum = cachedGeometry("hw:drum", () => new THREE.CylinderGeometry(0.0165, 0.0165, 0.014, 32).rotateX(Math.PI / 2));
  attachMesh(group, drum, darkBearing);
  const ring = cachedGeometry("hw:ring", () => new THREE.CylinderGeometry(0.013, 0.013, 0.004, 32).rotateX(Math.PI / 2));
  const cap = cachedGeometry("hw:cap", () => new THREE.CylinderGeometry(0.011, 0.011, 0.003, 32).rotateX(Math.PI / 2));
  const axle = cachedGeometry("hw:axle", () => new THREE.CylinderGeometry(0.0052, 0.0052, 0.005, 6).rotateX(Math.PI / 2));
  const capBolt = cachedGeometry("hw:cap-bolt", () => new THREE.CylinderGeometry(0.0016, 0.0016, 0.0025, 6).rotateX(Math.PI / 2));
  for (const side of [-1, 1]) {
    attachMesh(group, ring, steel, [0, 0, side * 0.009]);
    attachMesh(group, cap, darkMetal, [0, 0, side * 0.0115]);
    attachMesh(group, axle, steel, [0, 0, side * 0.0145]);
    for (const angle of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
      attachMesh(group, capBolt, steel, [
        Math.cos(angle) * 0.0072,
        Math.sin(angle) * 0.0072,
        side * 0.0134,
      ]);
    }
  }
  return group;
}

export function disposeRobotPartCaches(): void {
  for (const geometry of geometryCache.values()) geometry.dispose();
  geometryCache.clear();
  for (const material of materialCache.values()) material.dispose();
  materialCache.clear();
  for (const material of hardwareMaterialCache.values()) material.dispose();
  hardwareMaterialCache.clear();
}
