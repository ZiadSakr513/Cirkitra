import { mat3FromQuat, mat3Vec, vecAdd } from "./math.ts";
import { partCollisionShapes, type CollisionShape } from "./parts.ts";
import type { RobotPart, Vec3 } from "./schema.ts";

type Triangle = [Vec3, Vec3, Vec3];

const CYLINDER_SEGMENTS = 24;
const textEncoder = new TextEncoder();

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(vector: Vec3): Vec3 {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  if (!(length > 0) || !Number.isFinite(length)) return [0, 0, 1];
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

function transformShapePoint(shape: CollisionShape, local: Vec3): Vec3 {
  const rotation = mat3FromQuat(shape.quaternion);
  return vecAdd(shape.origin, mat3Vec(rotation, local));
}

function quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3): [Triangle, Triangle] {
  return [[a, b, c], [a, c, d]];
}

function boxTriangles(shape: Extract<CollisionShape, { type: "box" }>): Triangle[] {
  const [hx, hy, hz] = [shape.size[0] / 2, shape.size[1] / 2, shape.size[2] / 2];
  const corner = (x: number, y: number, z: number): Vec3 => transformShapePoint(shape, [x, y, z]);
  const x0 = -hx, x1 = hx, y0 = -hy, y1 = hy, z0 = -hz, z1 = hz;
  return [
    ...quad(corner(x1, y0, z0), corner(x1, y1, z0), corner(x1, y1, z1), corner(x1, y0, z1)), // +X
    ...quad(corner(x0, y1, z0), corner(x0, y0, z0), corner(x0, y0, z1), corner(x0, y1, z1)), // -X
    ...quad(corner(x1, y1, z0), corner(x0, y1, z0), corner(x0, y1, z1), corner(x1, y1, z1)), // +Y
    ...quad(corner(x0, y0, z0), corner(x1, y0, z0), corner(x1, y0, z1), corner(x0, y0, z1)), // -Y
    ...quad(corner(x0, y0, z1), corner(x1, y0, z1), corner(x1, y1, z1), corner(x0, y1, z1)), // +Z
    ...quad(corner(x0, y1, z0), corner(x1, y1, z0), corner(x1, y0, z0), corner(x0, y0, z0)), // -Z
  ];
}

function cylinderTriangles(shape: Extract<CollisionShape, { type: "cylinder" }>): Triangle[] {
  const radius = shape.radius;
  const half = shape.height / 2;
  const triangles: Triangle[] = [];
  const ring = (segment: number, z: number): Vec3 => {
    const angle = (segment / CYLINDER_SEGMENTS) * Math.PI * 2;
    return transformShapePoint(shape, [Math.cos(angle) * radius, Math.sin(angle) * radius, z]);
  };
  const bottomCenter = transformShapePoint(shape, [0, 0, -half]);
  const topCenter = transformShapePoint(shape, [0, 0, half]);
  for (let segment = 0; segment < CYLINDER_SEGMENTS; segment += 1) {
    const next = (segment + 1) % CYLINDER_SEGMENTS;
    const b0 = ring(segment, -half), b1 = ring(next, -half);
    const t0 = ring(segment, half), t1 = ring(next, half);
    triangles.push([b0, b1, t1], [b0, t1, t0]);
    triangles.push([topCenter, t0, t1]);
    triangles.push([bottomCenter, b1, b0]);
  }
  return triangles;
}

/** Build binary STL bytes for one part in link-local coordinates. */
export function buildPartStl(part: RobotPart): Uint8Array {
  const triangles = partCollisionShapes(part).flatMap((shape) => shape.type === "box" ? boxTriangles(shape) : cylinderTriangles(shape));
  const buffer = new ArrayBuffer(84 + triangles.length * 50);
  const view = new DataView(buffer);
  const header = textEncoder.encode("Cirkitra mechanical part binary STL").slice(0, 79);
  new Uint8Array(buffer, 0, 80).set(header);
  view.setUint32(80, triangles.length, true);
  let offset = 84;
  for (const [a, b, c] of triangles) {
    const normal = normalize(cross(sub(b, a), sub(c, a)));
    for (const value of normal) {
      view.setFloat32(offset, value, true);
      offset += 4;
    }
    for (const vertex of [a, b, c]) {
      for (const value of vertex) {
        if (!Number.isFinite(value)) throw new Error("Cannot write a non-finite vertex to STL.");
        view.setFloat32(offset, value, true);
        offset += 4;
      }
    }
    view.setUint16(offset, 0, true);
    offset += 2;
  }
  return new Uint8Array(buffer);
}

export function stlTriangleCount(bytes: Uint8Array): number {
  if (bytes.length < 84) throw new Error("STL file is truncated.");
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
}
