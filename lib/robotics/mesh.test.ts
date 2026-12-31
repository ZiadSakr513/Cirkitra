import assert from "node:assert/strict";
import test from "node:test";

import { compileRobotToMjcf } from "./compiler.ts";
import { buildMeshPartFromAsset, buildMeshSampleProject, decodeMeshPositions, importMeshFile, MESH_LIMITS, stlTriangleCount } from "./mesh.ts";
import { computeLinkPhysical } from "./parts.ts";
import { safeParseRoboticsProject } from "./schema.ts";
import { exportRobotUrdfBundle } from "./urdf.ts";

function binaryStl(triangles: Array<[[number, number, number], [number, number, number], [number, number, number]]>): Uint8Array {
  const buffer = new ArrayBuffer(84 + triangles.length * 50);
  const view = new DataView(buffer);
  view.setUint32(80, triangles.length, true);
  let offset = 84;
  for (const tri of triangles) {
    offset += 12;
    for (const vertex of tri) {
      for (const value of vertex) { view.setFloat32(offset, value, true); offset += 4; }
    }
    offset += 2;
  }
  return new Uint8Array(buffer);
}

function tinyGlb(): Uint8Array {
  const positions = new Float32Array([0, 0, 0, 0.02, 0, 0, 0, 0.02, 0]);
  const indices = new Uint16Array([0, 1, 2]);
  const bin = new Uint8Array(36 + 6 + 2);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(indices.buffer), 36);
  const json = {
    asset: { version: "2.0" },
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
      { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6 },
    ],
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPadded = new Uint8Array(Math.ceil(jsonBytes.length / 4) * 4);
  jsonPadded.set(jsonBytes);
  jsonPadded.fill(0x20, jsonBytes.length);
  const total = 12 + 8 + jsonPadded.length + 8 + bin.length;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonPadded.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonPadded, 20);
  const binHeader = 20 + jsonPadded.length;
  view.setUint32(binHeader, bin.length, true);
  view.setUint32(binHeader + 4, 0x004e4942, true);
  out.set(bin, binHeader + 8);
  return out;
}

const TWO_TRIANGLES: Array<[[number, number, number], [number, number, number], [number, number, number]]> = [
  [[0, 0, 0], [0.04, 0, 0], [0, 0.03, 0]],
  [[0, 0, 0], [0, 0, 0.025], [0.04, 0, 0]],
];

test("STL (binary + ascii), OBJ and GLB imports decode to size-limited quantized assets", () => {
  const stl = importMeshFile("Bracket.STL", binaryStl(TWO_TRIANGLES));
  assert.equal(stl.asset.id, "bracket");
  assert.equal(stl.asset.format, "stl");
  assert.equal(stl.asset.triangleCount, 2);
  assert.equal(stl.asset.vertexCount, 6);
  assert.equal(stl.asset.encoding, "int16-base64");
  const decoded = decodeMeshPositions(stl.asset);
  for (let i = 0; i < decoded.length; i += 1) {
    assert.ok(Math.abs(decoded[i]! - stl.positions[i]!) < 0.001, `quantized decode error at ${i}`);
  }

  const ascii = new TextEncoder().encode([
    "solid t",
    "facet normal 0 0 1", "outer loop", "vertex 0 0 0", "vertex 0.02 0 0", "vertex 0 0.01 0", "endloop", "endfacet",
    "facet normal 0 0 1", "outer loop", "vertex 0 0 0", "vertex 0 0.01 0", "vertex 0 0 0.01", "endloop", "endfacet",
    "endsolid t",
  ].join("\n"));
  const asciiAsset = importMeshFile("plate.stl", ascii);
  assert.equal(asciiAsset.asset.format, "stl");
  assert.equal(asciiAsset.asset.triangleCount, 2);

  const objText = ["v 0 0 0", "v 0.02 0 0", "v 0 0.02 0", "v 0 0 0.02", "f 1 2 3 4"].join("\n");
  const obj = importMeshFile("block.obj", new TextEncoder().encode(objText));
  assert.equal(obj.asset.format, "obj");
  assert.equal(obj.asset.triangleCount, 2);
  assert.ok(Math.abs(obj.asset.bounds.max[1] - 0.02) < 1e-9);

  const glb = importMeshFile("tri.glb", tinyGlb());
  assert.equal(glb.asset.format, "glb");
  assert.equal(glb.asset.triangleCount, 1);
  assert.ok(Math.abs(glb.asset.bounds.max[0] - 0.02) < 1e-6);
});

test("mesh import enforces security and size limits with clear errors", () => {
  assert.throws(() => importMeshFile("part.step", new Uint8Array([1, 2, 3])), /STEP import requires the isolated CAD converter/);
  assert.throws(() => importMeshFile("part.gltf", new Uint8Array([1])), /binary \.glb/);
  assert.throws(() => importMeshFile("part.xyz", new Uint8Array([1])), /Unsupported mesh format/);
  assert.throws(() => importMeshFile("empty.stl", new Uint8Array(0)), /empty/);
  const oversized = new Uint8Array(MESH_LIMITS.maxFileBytes + 1);
  assert.throws(() => importMeshFile("huge.stl", oversized), /limit/);
  const many = Array.from({ length: MESH_LIMITS.maxTriangles + 1 }, () => "f 1 2 3").join("\n");
  const obj = `v 0 0 0\nv 1 0 0\nv 0 1 0\n${many}\n`;
  assert.throws(() => importMeshFile("many.obj", new TextEncoder().encode(obj)), /triangles/);
  assert.throws(() => importMeshFile("bad.obj", new TextEncoder().encode("v 0 0 0\nf 1 2 3")), /invalid vertex index/);
  assert.throws(() => importMeshFile("bad.stl", new Uint8Array([1, 2, 3, 4])), /truncated|no readable|invalid/i);
});

test("mesh parts validate, compile with box collision proxy/mass, and export STL meshes in URDF", () => {
  const { asset, robot } = buildMeshSampleProject("bracket.stl", binaryStl(TWO_TRIANGLES));
  assert.equal(safeParseRoboticsProject(robot).success, true);
  const part = robot.links[0]!.parts[0]!;
  assert.equal(part.kind, "mesh");
  if (part.kind !== "mesh") return;
  assert.ok(Math.abs(part.proxySize[0]! - 0.04) < 1e-6);
  assert.ok(Math.abs(part.proxySize[2]! - 0.025) < 1e-6);
  assert.ok(Math.abs(part.origin?.[2] ?? 1) < 0.001, "mesh visual geometry is grounded so its lowest vertex sits at z=0");
  const physical = computeLinkPhysical(robot.links[0]!);
  assert.ok(Math.abs(physical.massKg - 0.04 * 0.03 * 0.025 * 2700) < 1e-4, "mesh proxy volume drives mass");
  const compiled = compileRobotToMjcf(robot);
  assert.match(compiled.xml, /<geom name="geom_base_0_0" type="box" pos="0 0 0\.0125\d*" quat="1 0 0 0" size="0\.01999\d+ 0\.01499\d+ 0\.01250000\d+"/);
  const bundle = exportRobotUrdfBundle(robot);
  assert.equal(bundle.meshes.length, 1);
  assert.equal(stlTriangleCount(bundle.meshes[0]!.data), 2, "URDF exports the imported triangle mesh, not the box proxy");

  const missingAsset = structuredClone(robot);
  (missingAsset.links[0]!.parts[0] as { assetId: string }).assetId = "ghost";
  const parsed = safeParseRoboticsProject(missingAsset);
  assert.equal(parsed.success, false);
  if (!parsed.success) {
    assert.ok(parsed.issues.some((issue) => /Unknown mesh asset "ghost"/.test(issue.message)), JSON.stringify(parsed.issues));
  }
  const badAsset = structuredClone(robot);
  badAsset.meshAssets = { [asset.id]: { ...asset, data: "AAAA" } };
  const badParsed = safeParseRoboticsProject(badAsset);
  assert.equal(badParsed.success, false);
  if (!badParsed.success) {
    assert.ok(badParsed.issues.some((issue) => /byte length does not match/.test(issue.message)), JSON.stringify(badParsed.issues));
  }
  const partFromAsset = buildMeshPartFromAsset(asset, { scale: 2 });
  assert.ok(Math.abs(partFromAsset.proxySize[0] - 0.08) < 1e-6 && Math.abs(partFromAsset.proxySize[1] - 0.06) < 1e-6 && Math.abs(partFromAsset.proxySize[2] - 0.05) < 1e-6);
});
