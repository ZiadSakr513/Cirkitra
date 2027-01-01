import { join } from "node:path";

import { createMeshAssetFromPositions, MESH_LIMITS, type RobotMeshAsset } from "./mesh.ts";

export const STEP_LIMITS = {
  maxFileBytes: 1024 * 1024,
  maxOutputTriangles: MESH_LIMITS.maxTriangles,
  maxOutputVertices: MESH_LIMITS.maxVertices,
  /** Wall-clock budget for the isolated CAD conversion. */
  timeLimitMs: 5000,
} as const;

export interface StepImportResult {
  asset: RobotMeshAsset;
  positions: number[];
  attempts: number;
  elapsedMs: number;
}

function assetIdFor(fileName: string): string {
  return fileName.toLowerCase().replace(/\.[^.]+$/, "").replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+|_+$/g, "").slice(0, 40) || "step_part";
}

/**
 * Import a STEP/STP file through the isolated OpenCascade WASM converter
 * (occt-import-js) with strict input size, triangle/vertex and time limits.
 * Tessellation starts fine and retries with coarser deflection when needed to
 * fit within the mesh asset caps; failures throw deterministic messages.
 */
export async function importStepFile(fileName: string, bytes: Uint8Array): Promise<StepImportResult> {
  const extension = fileName.toLowerCase().split(".").pop() ?? "";
  if (extension !== "step" && extension !== "stp") throw new Error(`Unsupported STEP file extension ".${extension}".`);
  if (bytes.byteLength === 0) throw new Error("STEP file is empty.");
  if (bytes.byteLength > STEP_LIMITS.maxFileBytes) {
    throw new Error(`STEP file is ${bytes.byteLength} bytes; the limit is ${STEP_LIMITS.maxFileBytes} bytes.`);
  }
  const headerText = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.byteLength, 512)));
  if (!/ISO-10303-21/i.test(headerText)) throw new Error("STEP file is missing the ISO-10303-21 header.");
  const start = Date.now();
  if (Date.now() - start > STEP_LIMITS.timeLimitMs) throw new Error("STEP conversion exceeded the time limit.");
  const occtimport = (await import("occt-import-js")).default;
  // Next/Turbopack rewrites __dirname for bundled server modules, so point the
  // Emscripten loader at the installed package's WASM binary explicitly.
  const occt = await occtimport({
    locateFile: (path: string) => join(process.cwd(), "node_modules", "occt-import-js", "dist", path),
  });
  let lastCounts = { triangles: 0, vertices: 0 };
  const deflections = [0.005, 0.02, 0.05, 0.1];
  for (let attempt = 0; attempt < deflections.length; attempt += 1) {
    if (Date.now() - start > STEP_LIMITS.timeLimitMs) {
      throw new Error(`STEP conversion exceeded the ${STEP_LIMITS.timeLimitMs} ms time limit.`);
    }
    const result = occt.ReadStepFile(bytes, {
      linearUnit: "meter",
      linearDeflectionType: "bounding_box_ratio",
      linearDeflection: deflections[attempt],
      angularDeflection: 0.5,
    });
    if (!result.success) throw new Error("STEP conversion failed: the CAD kernel could not read this file.");
    const positions: number[] = [];
    for (const mesh of result.meshes ?? []) {
      const source = mesh.attributes?.position?.array;
      const indices = mesh.index?.array;
      if (!source || !indices || indices.length < 3) continue;
      for (const index of indices) {
        const offset = index * 3;
        if (offset + 2 >= source.length) throw new Error("STEP mesh references an invalid vertex index.");
        positions.push(source[offset]!, source[offset + 1]!, source[offset + 2]!);
      }
    }
    lastCounts = { triangles: positions.length / 9, vertices: positions.length / 3 };
    if (Date.now() - start > STEP_LIMITS.timeLimitMs) {
      throw new Error(`STEP conversion exceeded the ${STEP_LIMITS.timeLimitMs} ms time limit.`);
    }
    if (positions.length === 0) throw new Error("STEP file contains no solid or surface geometry to tessellate.");
    if (lastCounts.triangles <= STEP_LIMITS.maxOutputTriangles && lastCounts.vertices <= STEP_LIMITS.maxOutputVertices) {
      const asset = createMeshAssetFromPositions(assetIdFor(fileName), "step", positions);
      return { asset, positions, attempts: attempt + 1, elapsedMs: Date.now() - start };
    }
  }
  throw new Error(`STEP file tessellates to ${lastCounts.triangles} triangles (${lastCounts.vertices} vertices); the limit is ${STEP_LIMITS.maxOutputTriangles} triangles / ${STEP_LIMITS.maxOutputVertices} vertices even at coarse deflection.`);
}
