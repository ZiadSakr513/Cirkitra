import { readBoundedJson } from "../../../../lib/http/bounded-json.ts";
import { MESH_LIMITS } from "../../../../lib/robotics/mesh.ts";
import { importStepFile, STEP_LIMITS } from "../../../../lib/robotics/step-import.ts";

export const runtime = "nodejs";

const MAX_REQUEST_BYTES = 2_000_000;

function decodeBase64(data: string): Uint8Array {
  if (data.length > Math.ceil(STEP_LIMITS.maxFileBytes / 3) * 4 + 4) throw new Error("STEP file exceeds the size limit.");
  const clean = data.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 !== 0) throw new Error("STEP payload is not valid base64.");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function POST(request: Request) {
  const bounded = await readBoundedJson(request, MAX_REQUEST_BYTES);
  if (!bounded.ok) {
    const status = bounded.reason === "too-large" ? 413 : 400;
    return Response.json({ error: `Invalid STEP request (${bounded.reason}).` }, { status });
  }
  const body = bounded.value;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return Response.json({ error: "Expected a JSON object with fileName and dataBase64." }, { status: 400 });
  }
  const record = body as Record<string, unknown>;
  const fileName = record.fileName;
  const dataBase64 = record.dataBase64;
  if (typeof fileName !== "string" || !/^[^\\/:*?"<>|]+\.(?:step|stp)$/i.test(fileName) || fileName.length > 180) {
    return Response.json({ error: "fileName must be a .step or .stp file name." }, { status: 400 });
  }
  if (typeof dataBase64 !== "string") {
    return Response.json({ error: "dataBase64 must be a base64 string." }, { status: 400 });
  }
  try {
    const bytes = decodeBase64(dataBase64);
    if (bytes.byteLength > MESH_LIMITS.maxFileBytes || bytes.byteLength > STEP_LIMITS.maxFileBytes) {
      return Response.json({ error: "STEP file exceeds the size limit." }, { status: 413 });
    }
    const imported = await importStepFile(fileName, bytes);
    return Response.json({
      asset: imported.asset,
      attempts: imported.attempts,
      elapsedMs: imported.elapsedMs,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "STEP conversion failed.";
    return Response.json({ error: message }, { status: 400 });
  }
}
