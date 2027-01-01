import type { Vec3 } from "./schema.ts";

export interface ConvexHullResult {
  /** Unique hull vertices in deterministic input order. */
  vertices: Vec3[];
  /** Outward-oriented triangles referencing vertices. */
  faces: Array<[number, number, number]>;
  /** Hull volume in input units cubed. */
  volume: number;
  /** Volumetric centroid in input coordinates. */
  centroid: Vec3;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const lengthSq = (a: Vec3): number => dot(a, a);
const average = (points: readonly Vec3[]): Vec3 => {
  const out: Vec3 = [0, 0, 0];
  for (const point of points) {
    out[0] += point[0];
    out[1] += point[1];
    out[2] += point[2];
  }
  return [out[0] / points.length, out[1] / points.length, out[2] / points.length];
};

interface Face { a: number; b: number; c: number }

/**
 * Deterministic incremental 3D convex hull. Returns null for degenerate
 * (empty, fewer than 4 unique, collinear or coplanar) inputs so callers can
 * fall back to a primitive proxy. Complexity is fine for the mesh caps
 * (<= 1500 triangles); hull face counts stay small.
 */
export function computeConvexHull(input: readonly Vec3[]): ConvexHullResult | null {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const point of input) {
    if (!Number.isFinite(point[0]) || !Number.isFinite(point[1]) || !Number.isFinite(point[2])) continue;
    if (point[0] < minX) minX = point[0];
    if (point[1] < minY) minY = point[1];
    if (point[2] < minZ) minZ = point[2];
    if (point[0] > maxX) maxX = point[0];
    if (point[1] > maxY) maxY = point[1];
    if (point[2] > maxZ) maxZ = point[2];
  }
  const scale = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  if (!(scale > 0) || !Number.isFinite(scale)) return null;
  const eps = scale * 1e-9;
  const epsSq = eps * eps;

  const points: Vec3[] = [];
  const seen = new Set<string>();
  for (const point of input) {
    if (!Number.isFinite(point[0]) || !Number.isFinite(point[1]) || !Number.isFinite(point[2])) continue;
    const key = `${Math.round(point[0] / eps)},${Math.round(point[1] / eps)},${Math.round(point[2] / eps)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    points.push([point[0], point[1], point[2]]);
  }
  if (points.length < 4) return null;

  // Deterministic initial simplex: lexicographic extreme, farthest point,
  // largest triangle area, largest plane distance.
  let i0 = 0;
  for (let i = 1; i < points.length; i += 1) {
    const p = points[i]!, q = points[i0]!;
    if (p[0] < q[0] - eps || (Math.abs(p[0] - q[0]) <= eps && p[1] < q[1] - eps) || (Math.abs(p[0] - q[0]) <= eps && Math.abs(p[1] - q[1]) <= eps && p[2] < q[2])) i0 = i;
  }
  let i1 = -1, best = -1;
  for (let i = 0; i < points.length; i += 1) {
    const d = lengthSq(sub(points[i]!, points[i0]!));
    if (d > best) { best = d; i1 = i; }
  }
  if (i1 < 0 || best <= epsSq) return null;
  let i2 = -1; best = -1;
  const e01 = sub(points[i1]!, points[i0]!);
  for (let i = 0; i < points.length; i += 1) {
    if (i === i0 || i === i1) continue;
    const areaSq = lengthSq(cross(e01, sub(points[i]!, points[i0]!)));
    if (areaSq > best) { best = areaSq; i2 = i; }
  }
  if (i2 < 0 || best <= epsSq * lengthSq(e01)) return null;
  let i3 = -1; best = -1;
  const normal012 = cross(sub(points[i1]!, points[i0]!), sub(points[i2]!, points[i0]!));
  const normalLengthSq = lengthSq(normal012);
  if (normalLengthSq <= epsSq) return null;
  for (let i = 0; i < points.length; i += 1) {
    if (i === i0 || i === i1 || i === i2) continue;
    const distance = Math.abs(dot(normal012, sub(points[i]!, points[i0]!))) / Math.sqrt(normalLengthSq);
    if (distance > best) { best = distance; i3 = i; }
  }
  if (i3 < 0 || best <= eps) return null;

  const interior = average([points[i0]!, points[i1]!, points[i2]!, points[i3]!]);
  const orient = (a: number, b: number, c: number): Face | null => {
    const normal = cross(sub(points[b]!, points[a]!), sub(points[c]!, points[a]!));
    const area = Math.sqrt(lengthSq(normal));
    if (!(area > epsSq)) return null;
    // Outward normal must point away from the interior point.
    if (dot(normal, sub(interior, points[a]!)) > 0) return { a, b: c, c: b };
    return { a, b, c };
  };

  const initialFaces: Array<[number, number, number]> = [
    [i0, i1, i2], [i0, i3, i1], [i0, i2, i3], [i1, i3, i2],
  ];
  let faces: Face[] = [];
  for (const [a, b, c] of initialFaces) {
    const face = orient(a, b, c);
    if (!face) return null;
    faces.push(face);
  }

  const faceNormal = (face: Face): Vec3 =>
    cross(sub(points[face.b]!, points[face.a]!), sub(points[face.c]!, points[face.a]!));
  const signedDistance = (face: Face, point: Vec3): number => {
    const normal = faceNormal(face);
    const length = Math.sqrt(lengthSq(normal));
    if (!(length > 0)) return 0;
    return dot(normal, sub(point, points[face.a]!)) / length;
  };

  for (let i = 0; i < points.length; i += 1) {
    if (i === i0 || i === i1 || i === i2 || i === i3) continue;
    const point = points[i]!;
    const visible: Face[] = [];
    for (const face of faces) {
      if (signedDistance(face, point) > eps) visible.push(face);
    }
    if (visible.length === 0) continue;

    // Horizon = directed edges of visible faces that are not shared with
    // another visible face (shared edges cancel with their reverse).
    const edges = new Set<string>();
    const addEdge = (u: number, v: number) => {
      const forward = `${u},${v}`;
      const reverse = `${v},${u}`;
      if (edges.has(reverse)) edges.delete(reverse);
      else edges.add(forward);
    };
    const visibleSet = new Set(visible);
    for (const face of visible) {
      addEdge(face.a, face.b);
      addEdge(face.b, face.c);
      addEdge(face.c, face.a);
    }
    const nextFaces = faces.filter((face) => !visibleSet.has(face));
    for (const key of edges) {
      const [uText, vText] = key.split(",");
      const u = Number(uText), v = Number(vText);
      const face = orient(u, v, i);
      if (face) nextFaces.push(face);
    }
    faces = nextFaces;
    if (faces.length < 4) return null;
  }

  // Remap used vertices deterministically by original index.
  const used = new Set<number>();
  for (const face of faces) {
    used.add(face.a); used.add(face.b); used.add(face.c);
  }
  const indices = [...used].sort((a, b) => a - b);
  const indexMap = new Map<number, number>();
  const vertices: Vec3[] = [];
  for (const oldIndex of indices) {
    indexMap.set(oldIndex, vertices.length);
    const p = points[oldIndex]!;
    vertices.push([p[0], p[1], p[2]]);
  }
  const remapped: Array<[number, number, number]> = faces.map((face) => [
    indexMap.get(face.a)!, indexMap.get(face.b)!, indexMap.get(face.c)!,
  ]);

  let volume6 = 0;
  const centroidAcc: Vec3 = [0, 0, 0];
  for (const [a, b, c] of remapped) {
    const pa = vertices[a]!, pb = vertices[b]!, pc = vertices[c]!;
    const vol6 = dot(pa, cross(pb, pc));
    volume6 += vol6;
    const tetraCentroid: Vec3 = [(pa[0] + pb[0] + pc[0]) / 4, (pa[1] + pb[1] + pc[1]) / 4, (pa[2] + pb[2] + pc[2]) / 4];
    centroidAcc[0] += vol6 * tetraCentroid[0];
    centroidAcc[1] += vol6 * tetraCentroid[1];
    centroidAcc[2] += vol6 * tetraCentroid[2];
  }
  const volume = volume6 / 6;
  if (!(Math.abs(volume) > epsSq * eps || Math.abs(volume) > 1e-15) || !Number.isFinite(volume)) return null;
  const centroid: Vec3 = [centroidAcc[0] / volume6, centroidAcc[1] / volume6, centroidAcc[2] / volume6];
  if (!centroid.every(Number.isFinite)) return null;
  return { vertices, faces: remapped, volume: Math.abs(volume), centroid };
}
