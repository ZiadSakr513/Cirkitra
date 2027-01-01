import { computeConvexHull } from "./convex-hull.ts";
import type { MaterialId } from "./materials.ts";
import { mat3FromEulerDeg, mat3FromQuat, mat3Vec, vecAdd } from "./math.ts";
import { partCollisionShapes, type CollisionShape } from "./parts.ts";
import type { RoboticsProject, RobotPart, Vec3 } from "./schema.ts";

type Triangle = [Vec3, Vec3, Vec3];
const CYLINDER_SEGMENTS = 24;
const stlTextEncoder = new TextEncoder();

function sub(a: Vec3, b: Vec3): Vec3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function cross(a: Vec3, b: Vec3): Vec3 { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function normalize(v: Vec3): Vec3 { const l = Math.hypot(v[0], v[1], v[2]); return l > 0 && Number.isFinite(l) ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1]; }
function transformShapePoint(shape: CollisionShape, local: Vec3): Vec3 { return vecAdd(shape.origin, mat3Vec(mat3FromQuat(shape.quaternion), local)); }
function quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3): [Triangle, Triangle] { return [[a, b, c], [a, c, d]]; }

function boxTriangles(shape: Extract<CollisionShape, { type: "box" }>): Triangle[] {
  const [hx, hy, hz] = [shape.size[0] / 2, shape.size[1] / 2, shape.size[2] / 2];
  const corner = (x: number, y: number, z: number): Vec3 => transformShapePoint(shape, [x, y, z]);
  const x0 = -hx, x1 = hx, y0 = -hy, y1 = hy, z0 = -hz, z1 = hz;
  return [
    ...quad(corner(x1, y0, z0), corner(x1, y1, z0), corner(x1, y1, z1), corner(x1, y0, z1)),
    ...quad(corner(x0, y1, z0), corner(x0, y0, z0), corner(x0, y0, z1), corner(x0, y1, z1)),
    ...quad(corner(x1, y1, z0), corner(x0, y1, z0), corner(x0, y1, z1), corner(x1, y1, z1)),
    ...quad(corner(x0, y0, z0), corner(x1, y0, z0), corner(x1, y0, z1), corner(x0, y0, z1)),
    ...quad(corner(x0, y0, z1), corner(x1, y0, z1), corner(x1, y1, z1), corner(x0, y1, z1)),
    ...quad(corner(x0, y1, z0), corner(x1, y1, z0), corner(x1, y0, z0), corner(x0, y0, z0)),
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
    triangles.push([b0, b1, t1], [b0, t1, t0], [topCenter, t0, t1], [bottomCenter, b1, b0]);
  }
  return triangles;
}

function stlFromTriangles(triangles: Triangle[], headerText: string): Uint8Array {
  const buffer = new ArrayBuffer(84 + triangles.length * 50);
  const view = new DataView(buffer);
  new Uint8Array(buffer, 0, 80).set(stlTextEncoder.encode(headerText).slice(0, 79));
  view.setUint32(80, triangles.length, true);
  let offset = 84;
  for (const [a, b, c] of triangles) {
    const normal = normalize(cross(sub(b, a), sub(c, a)));
    for (const value of normal) { view.setFloat32(offset, value, true); offset += 4; }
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

/** Build binary STL bytes for one part in link-local coordinates (proxy geometry, including mesh parts). */
export function buildPartStl(part: RobotPart): Uint8Array {
  const triangles = partCollisionShapes(part).flatMap((shape) => {
    if (shape.type === "box") return boxTriangles(shape);
    if (shape.type === "cylinder") return cylinderTriangles(shape);
    // Convex shapes only arise when mesh assets are supplied; this helper is
    // used for primitive parts, but keep a deterministic fallback triangulation.
    const rotation = mat3FromQuat(shape.quaternion);
    return shape.faces.map(([a, b, c]): Triangle => [
      vecAdd(shape.origin, mat3Vec(rotation, shape.vertices[a]!)),
      vecAdd(shape.origin, mat3Vec(rotation, shape.vertices[b]!)),
      vecAdd(shape.origin, mat3Vec(rotation, shape.vertices[c]!)),
    ]);
  });
  return stlFromTriangles(triangles, "Cirkitra mechanical part binary STL");
}

export function stlTriangleCount(bytes: Uint8Array): number {
  if (bytes.length < 84) throw new Error("STL file is truncated.");
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
}

/** Build STL bytes from an imported mesh asset (visual triangle soup, scaled and optionally placed in link-local coordinates). */
export function buildMeshAssetStl(asset: RobotMeshAsset, scale = 1, placement?: { origin: Vec3; rotationDeg?: Vec3 }): Uint8Array {
  const positions = decodeMeshPositions(asset);
  const rotation = placement ? mat3FromEulerDeg(placement.rotationDeg ?? [0, 0, 0]) : undefined;
  const point = (i: number): Vec3 => {
    const local: Vec3 = [positions[i]! * scale, positions[i + 1]! * scale, positions[i + 2]! * scale];
    if (!placement || !rotation) return local;
    return vecAdd(placement.origin, mat3Vec(rotation, local));
  };
  const triangles: Triangle[] = [];
  for (let i = 0; i < positions.length; i += 9) {
    triangles.push([point(i), point(i + 3), point(i + 6)]);
  }
  return stlFromTriangles(triangles, `Cirkitra mesh asset ${asset.id} binary STL`);
}

export const MESH_LIMITS = {
  maxFileBytes: 2 * 1024 * 1024,
  maxTriangles: 1500,
  maxVertices: 4500,
  maxAssets: 16,
  /** Hull vertex cap for the convex collision proxy; larger hulls fall back to the deterministic box proxy. */
  maxProxyHullVertices: 256,
  maxProxyHullFaces: 512,
} as const;

export type MeshCollisionProxy =
  | {
    kind: "convex";
    vertices: Vec3[];
    faces: Array<[number, number, number]>;
    volume: number;
    centroid: Vec3;
  }
  | {
    /** Deterministic primitive fallback when the hull is degenerate or exceeds the cap. */
    kind: "box";
    size: Vec3;
    center: Vec3;
    volume: number;
  };

const proxyCache = new WeakMap<RobotMeshAsset, MeshCollisionProxy>();

const MIN_FALLBACK_PROXY_EXTENT_M = 0.001;

function boxProxyForAsset(asset: RobotMeshAsset): MeshCollisionProxy {
  const size: Vec3 = [
    Math.max(MIN_FALLBACK_PROXY_EXTENT_M, asset.bounds.max[0] - asset.bounds.min[0]),
    Math.max(MIN_FALLBACK_PROXY_EXTENT_M, asset.bounds.max[1] - asset.bounds.min[1]),
    Math.max(MIN_FALLBACK_PROXY_EXTENT_M, asset.bounds.max[2] - asset.bounds.min[2]),
  ];
  const center: Vec3 = [
    (asset.bounds.min[0] + asset.bounds.max[0]) / 2,
    (asset.bounds.min[1] + asset.bounds.max[1]) / 2,
    (asset.bounds.min[2] + asset.bounds.max[2]) / 2,
  ];
  return { kind: "box", size, center, volume: size[0] * size[1] * size[2] };
}

/**
 * Deterministic collision proxy for a mesh asset: simplified convex hull
 * when the geometry is a valid 3D polyhedron within the hull caps, otherwise
 * a primitive box proxy built from the asset bounds.
 */
export function meshAssetCollisionProxy(asset: RobotMeshAsset): MeshCollisionProxy {
  const cached = proxyCache.get(asset);
  if (cached) return cached;
  const positions = decodeMeshPositions(asset);
  const points: Vec3[] = [];
  for (let i = 0; i < positions.length; i += 3) points.push([positions[i]!, positions[i + 1]!, positions[i + 2]!]);
  const hull = computeConvexHull(points);
  let proxy: MeshCollisionProxy;
  if (
    hull
    && hull.vertices.length <= MESH_LIMITS.maxProxyHullVertices
    && hull.faces.length <= MESH_LIMITS.maxProxyHullFaces
  ) {
    proxy = { kind: "convex", vertices: hull.vertices, faces: hull.faces, volume: hull.volume, centroid: hull.centroid };
  } else {
    proxy = boxProxyForAsset(asset);
  }
  proxyCache.set(asset, proxy);
  return proxy;
}

export type MeshAssetFormat = "stl" | "obj" | "glb" | "step";

export interface RobotMeshAsset {
  id: string;
  format: MeshAssetFormat;
  encoding: "int16-base64";
  bounds: { min: Vec3; max: Vec3 };
  /** Triangle-soup vertex count (triangles * 3). */
  vertexCount: number;
  triangleCount: number;
  /** Base64 of Int16 little-endian normalized coordinates (3 per vertex). */
  data: string;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    out += B64[a >> 2]! + B64[((a & 3) << 4) | (b >> 4)]! + (i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >> 6)]! : "=") + (i + 2 < bytes.length ? B64[c & 63]! : "=");
  }
  return out;
}

function base64ToBytes(data: string): Uint8Array {
  const clean = data.replace(/\s+/g, "");
  const lookup = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i += 1) lookup[B64.charCodeAt(i)] = i;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const a = lookup[clean.charCodeAt(i)] ?? 0;
    const b = lookup[clean.charCodeAt(i + 1)] ?? 0;
    const c = clean[i + 2] === "=" ? 0 : lookup[clean.charCodeAt(i + 2)] ?? 0;
    const d = clean[i + 3] === "=" ? 0 : lookup[clean.charCodeAt(i + 3)] ?? 0;
    out.push((a << 2) | (b >> 4), ((b & 15) << 4) | (c >> 2), ((c & 3) << 6) | d);
    if (clean[i + 2] === "=" || clean[i + 3] === "=") break;
  }
  return Uint8Array.from(out);
}

function finiteCheck(value: number, label: string): number {
  if (!Number.isFinite(value)) throw new Error(`Mesh has non-finite ${label}.`);
  return value;
}

function triangleSoupToAsset(id: string, format: MeshAssetFormat, positions: number[]): RobotMeshAsset {
  if (positions.length === 0 || positions.length % 9 !== 0) {
    throw new Error("Mesh contains no valid triangles.");
  }
  const triangleCount = positions.length / 9;
  if (triangleCount > MESH_LIMITS.maxTriangles) {
    throw new Error(`Mesh has ${triangleCount} triangles; the limit is ${MESH_LIMITS.maxTriangles}.`);
  }
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 1) {
    const value = finiteCheck(positions[i]!, "coordinate");
    const axis = i % 3;
    if (value < min[axis]!) min[axis] = value;
    if (value > max[axis]!) max[axis] = value;
  }
  const span = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  if (!(span > 1e-9)) throw new Error("Mesh is degenerate (zero extent).");
  const ints = new Int16Array(positions.length);
  for (let i = 0; i < positions.length; i += 1) {
    const axis = i % 3;
    const range = max[axis]! - min[axis]!;
    const t = range > 1e-12 ? (positions[i]! - min[axis]!) / range : 0;
    ints[i] = Math.max(-32768, Math.min(32767, Math.round(t * 65535 - 32768)));
  }
  const bytes = new Uint8Array(ints.buffer, ints.byteOffset, ints.byteLength);
  return {
    id,
    format,
    encoding: "int16-base64",
    bounds: { min, max },
    vertexCount: positions.length / 3,
    triangleCount,
    data: bytesToBase64(bytes),
  };
}

/** Decode an asset back to float triangle-soup positions (unscaled, asset local units). */
export function decodeMeshPositions(asset: RobotMeshAsset): Float32Array {
  const bytes = base64ToBytes(asset.data);
  if (bytes.byteLength !== asset.vertexCount * 3 * 2) throw new Error(`Mesh asset "${asset.id}" data length does not match its vertex count.`);
  const ints = new Int16Array(bytes.buffer, bytes.byteOffset, asset.vertexCount * 3);
  const out = new Float32Array(asset.vertexCount * 3);
  for (let i = 0; i < out.length; i += 1) {
    const axis = i % 3;
    const min = asset.bounds.min[axis]!;
    const max = asset.bounds.max[axis]!;
    const t = (ints[i]! + 32768) / 65535;
    out[i] = min + t * (max - min);
  }
  return out;
}

export function validateMeshAsset(asset: RobotMeshAsset): string[] {
  const issues: string[] = [];
  if (!/^[a-z][a-z0-9_]*$/.test(asset.id)) issues.push("Mesh asset id must be a lowercase slug.");
  if (!["stl", "obj", "glb", "step"].includes(asset.format)) issues.push("Unsupported mesh asset format.");
  if (asset.encoding !== "int16-base64") issues.push("Unsupported mesh asset encoding.");
  if (!Number.isInteger(asset.triangleCount) || asset.triangleCount < 1 || asset.triangleCount > MESH_LIMITS.maxTriangles) {
    issues.push(`Mesh asset "${asset.id}" triangleCount must be 1..${MESH_LIMITS.maxTriangles}.`);
  }
  if (asset.vertexCount !== asset.triangleCount * 3 || asset.vertexCount > MESH_LIMITS.maxVertices) {
    issues.push(`Mesh asset "${asset.id}" vertexCount must equal triangleCount * 3 and be at most ${MESH_LIMITS.maxVertices}.`);
  }
  for (const key of ["min", "max"] as const) {
    const bound = asset.bounds?.[key];
    if (!Array.isArray(bound) || bound.length !== 3 || bound.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
      issues.push(`Mesh asset "${asset.id}" bounds.${key} must be three finite numbers.`);
    }
  }
  if (typeof asset.data !== "string" || asset.data.length === 0) {
    issues.push(`Mesh asset "${asset.id}" needs base64 data.`);
  } else {
    try {
      const bytes = base64ToBytes(asset.data);
      if (bytes.byteLength !== asset.vertexCount * 3 * 2) issues.push(`Mesh asset "${asset.id}" data byte length does not match vertexCount.`);
      for (let i = 0; i < Math.min(bytes.byteLength, 6); i += 1) {
        if (bytes[i] === undefined) issues.push(`Mesh asset "${asset.id}" data is invalid.`);
      }
    } catch {
      issues.push(`Mesh asset "${asset.id}" data is not valid base64.`);
    }
  }
  return issues;
}

function parseStl(bytes: Uint8Array): { format: MeshAssetFormat; positions: number[] } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let triangleCount = -1;
  if (bytes.byteLength >= 84) {
    const n = view.getUint32(80, true);
    if (n > 0 && 84 + n * 50 <= bytes.byteLength) triangleCount = n;
  }
  let positions: number[] = [];
  if (triangleCount > 0 && 84 + triangleCount * 50 === bytes.byteLength) {
    if (triangleCount > MESH_LIMITS.maxTriangles) throw new Error(`Mesh has ${triangleCount} triangles; the limit is ${MESH_LIMITS.maxTriangles}.`);
    for (let t = 0; t < triangleCount; t += 1) {
      const base = 84 + t * 50 + 12;
      for (let v = 0; v < 3; v += 1) {
        for (let a = 0; a < 3; a += 1) positions.push(view.getFloat32(base + (v * 3 + a) * 4, true));
      }
    }
  } else {
    const text = new TextDecoder().decode(bytes);
    const matches = [...text.matchAll(/\bvertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g)];
    if (matches.length === 0) throw new Error("STL file contains no readable triangles.");
    if (matches.length % 3 !== 0) throw new Error("STL vertices do not form complete triangles.");
    if (matches.length / 3 > MESH_LIMITS.maxTriangles) throw new Error(`Mesh has ${matches.length / 3} triangles; the limit is ${MESH_LIMITS.maxTriangles}.`);
    positions = matches.flatMap((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
  }
  return { format: "stl", positions };
}

function parseObj(text: string): { format: MeshAssetFormat; positions: number[] } {
  const vertices: number[][] = [];
  const positions: number[] = [];
  let triangles = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("v ")) {
      const parts = line.split(/\s+/);
      const vertex = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
      if (vertex.some((value) => !Number.isFinite(value))) throw new Error("OBJ vertex has non-numeric coordinates.");
      vertices.push(vertex);
    } else if (line.startsWith("f ")) {
      const refs = line.split(/\s+/).slice(1).map((token) => {
        const index = Number(token.split("/")[0]);
        return index < 0 ? vertices.length + index : index - 1;
      });
      if (refs.length < 3 || refs.some((index) => !Number.isInteger(index) || !vertices[index])) {
        throw new Error("OBJ face references an invalid vertex index.");
      }
      for (let i = 1; i + 1 < refs.length; i += 1) {
        triangles += 1;
        if (triangles > MESH_LIMITS.maxTriangles) throw new Error(`Mesh exceeds the limit of ${MESH_LIMITS.maxTriangles} triangles.`);
        for (const index of [refs[0]!, refs[i]!, refs[i + 1]!]) positions.push(...vertices[index]!);
      }
    }
  }
  if (positions.length === 0) throw new Error("OBJ file contains no faces.");
  return { format: "obj", positions };
}

function parseGlb(bytes: Uint8Array): { format: MeshAssetFormat; positions: number[] } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) {
    throw new Error("GLB file has an invalid header.");
  }
  const jsonLength = view.getUint32(12, true);
  const jsonType = view.getUint32(16, true);
  if (jsonType !== 0x4e4f534a) throw new Error("GLB first chunk is not JSON.");
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))) as {
    meshes?: Array<{ primitives?: Array<{ attributes?: { POSITION?: number }; indices?: number; mode?: number }> }>;
    accessors?: Array<{ bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string }>;
    bufferViews?: Array<{ byteOffset?: number; byteLength: number; byteStride?: number }>;
  };
  const binStart = 20 + jsonLength + 8;
  const primitive = json.meshes?.flatMap((mesh) => mesh.primitives ?? [])[0];
  if (!primitive?.attributes?.POSITION && primitive?.attributes?.POSITION !== 0) throw new Error("GLB has no mesh POSITION attribute.");
  const accessorInfo = (index: number, components: number) => {
    const accessor = json.accessors?.[index];
    if (!accessor || (!accessor.bufferView && accessor.bufferView !== 0)) throw new Error("GLB accessor is invalid.");
    const bufferView = json.bufferViews?.[accessor.bufferView];
    if (!bufferView) throw new Error("GLB bufferView is invalid.");
    const size = accessor.componentType === 5126 ? 4 : accessor.componentType === 5125 ? 4 : accessor.componentType === 5123 ? 2 : 1;
    const stride = bufferView.byteStride ?? components * size;
    const start = binStart + (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    return { accessor, start, stride, size };
  };
  const readFloatAccessor = (index: number, components: number): number[][] => {
    const { accessor, start, stride, size } = accessorInfo(index, components);
    if (accessor.componentType !== 5126) throw new Error("GLB positions must use float32 accessors.");
    const rows: number[][] = [];
    for (let i = 0; i < accessor.count; i += 1) {
      const row: number[] = [];
      for (let c = 0; c < components; c += 1) {
        const at = start + i * stride + c * size;
        if (at < 0 || at + 4 > view.byteLength) throw new Error("GLB accessor exceeds binary chunk.");
        row.push(view.getFloat32(at, true));
      }
      rows.push(row);
    }
    return rows;
  };
  const readIndexAccessor = (index: number): number[] => {
    const { accessor, start, stride, size } = accessorInfo(index, 1);
    const out: number[] = [];
    for (let i = 0; i < accessor.count; i += 1) {
      const at = start + i * stride;
      if (at < 0 || at + size > view.byteLength) throw new Error("GLB accessor exceeds binary chunk.");
      out.push(accessor.componentType === 5123 ? view.getUint16(at, true) : accessor.componentType === 5125 ? view.getUint32(at, true) : view.getUint8(at));
    }
    return out;
  };
  const positionsAttr = readFloatAccessor(primitive.attributes.POSITION, 3);
  const indices = primitive.indices !== undefined ? readIndexAccessor(primitive.indices) : positionsAttr.map((_, index) => index);
  if (indices.length < 3 || indices.length % 3 !== 0) throw new Error("GLB primitive is not triangle geometry.");
  if (indices.length / 3 > MESH_LIMITS.maxTriangles) throw new Error(`Mesh exceeds the limit of ${MESH_LIMITS.maxTriangles} triangles.`);
  const positions: number[] = [];
  for (const index of indices) {
    const vertex = positionsAttr[index];
    if (!vertex) throw new Error("GLB index references an unknown vertex.");
    positions.push(vertex[0]!, vertex[1]!, vertex[2]!);
  }
  return { format: "glb", positions };
}

export interface ImportedMeshAsset {
  asset: RobotMeshAsset;
  positions: number[];
}

/** Parse an STL (ascii/binary), OBJ, or GLB file into a size-limited mesh asset. */
export function importMeshFile(fileName: string, bytes: Uint8Array): ImportedMeshAsset {
  if (bytes.byteLength === 0) throw new Error("Mesh file is empty.");
  if (bytes.byteLength > MESH_LIMITS.maxFileBytes) {
    throw new Error(`Mesh file is ${bytes.byteLength} bytes; the limit is ${MESH_LIMITS.maxFileBytes} bytes.`);
  }
  const extension = fileName.toLowerCase().split(".").pop() ?? "";
  if (extension === "step" || extension === "stp") {
    throw new Error("STEP files are converted asynchronously via the isolated CAD converter; use importStepFile() (or the STEP import endpoint) instead of importMeshFile().");
  }
  if (extension === "gltf") throw new Error("Plain .gltf JSON files are not supported; export a binary .glb instead.");
  let parsed: { format: MeshAssetFormat; positions: number[] };
  if (extension === "stl") parsed = parseStl(bytes);
  else if (extension === "obj") parsed = parseObj(new TextDecoder().decode(bytes));
  else if (extension === "glb") parsed = parseGlb(bytes);
  else throw new Error(`Unsupported mesh format ".${extension}". Use STL, OBJ, or GLB.`);
  const id = fileName.toLowerCase().replace(/\.[^.]+$/, "").replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+|_+$/g, "").slice(0, 40) || "mesh";
  const asset = triangleSoupToAsset(id, parsed.format, parsed.positions);
  return { asset, positions: parsed.positions };
}

/** Build a validated, quantized mesh asset from raw triangle-soup positions (used by STEP conversion). */
export function createMeshAssetFromPositions(id: string, format: MeshAssetFormat, positions: number[]): RobotMeshAsset {
  return triangleSoupToAsset(id, format, positions);
}

/** Create a mechanical `mesh` part (convex proxy + visual asset reference) from an imported asset. */
export function buildMeshPartFromAsset(
  asset: RobotMeshAsset,
  options: { assetId?: string; scale?: number; origin?: Vec3; rotationDeg?: Vec3; material?: MaterialId; massKg?: number } = {},
): Extract<RobotPart, { kind: "mesh" }> {
  const scale = options.scale ?? 1;
  const center = asset.bounds.min.map((value, axis) => ((value + asset.bounds.max[axis]!) / 2) * scale) as Vec3;
  const size = asset.bounds.max.map((value, axis) =>
    Math.max(MIN_FALLBACK_PROXY_EXTENT_M * scale, (value - asset.bounds.min[axis]!) * scale)) as Vec3;
  return {
    kind: "mesh",
    assetId: options.assetId ?? asset.id,
    scale,
    proxySize: size,
    proxyCenter: center,
    origin: options.origin ?? [0, 0, 0],
    rotationDeg: options.rotationDeg ?? [0, 0, 0],
    material: options.material ?? "aluminum",
    ...(options.massKg !== undefined ? { massKg: options.massKg } : {}),
  };
}

/** Build a self-contained grounded RoboticsProject displaying one imported mesh asset. */
export function buildMeshProjectFromAsset(asset: RobotMeshAsset, assetKey = asset.id): { robot: RoboticsProject; asset: RobotMeshAsset; project: RoboticsProject } {
  const part = buildMeshPartFromAsset(asset, { assetId: assetKey });
  // Ground the mesh so the robot root rests on z=0.
  part.origin = [-(part.proxyCenter?.[0] ?? 0), -(part.proxyCenter?.[1] ?? 0), -asset.bounds.min[2] * (part.scale ?? 1)];
  const robot: RoboticsProject = {
    schemaVersion: 1,
    name: `Imported ${asset.format.toUpperCase()} part`,
    links: [{ id: "base", name: "Imported mesh part", parts: [{ ...part, assetId: assetKey }] }],
    joints: [],
    meshAssets: { [assetKey]: asset },
  };
  return { robot, asset, project: robot };
}

/** Build a self-contained RoboticsProject holding a single imported mesh part on a grounded base. */
export function buildMeshSampleProject(fileName: string, bytes: Uint8Array): { robot: RoboticsProject; asset: RobotMeshAsset; project: RoboticsProject } {
  const imported = importMeshFile(fileName, bytes);
  return buildMeshProjectFromAsset(imported.asset);
}
