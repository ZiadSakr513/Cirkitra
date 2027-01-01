import { readBoundedJson } from "../../../../lib/http/bounded-json.ts";
import { buildRobotCadPackage } from "../../../../lib/robotics/cad/robot-cad.ts";
import { safeParseRoboticsProject } from "../../../../lib/robotics/schema.ts";

export const runtime = "nodejs";

const MAX_REQUEST_BYTES = 2_000_000;

export async function POST(request: Request) {
  const bounded = await readBoundedJson(request, MAX_REQUEST_BYTES);
  if (!bounded.ok) {
    const status = bounded.reason === "too-large" ? 413 : 400;
    return Response.json({ error: `Invalid CAD request (${bounded.reason}).` }, { status });
  }
  const body = bounded.value;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return Response.json({ error: "Expected a JSON object with a robot field." }, { status: 400 });
  }
  const robot = (body as Record<string, unknown>).robot;
  if (robot === undefined) {
    return Response.json({ error: "robot is required." }, { status: 400 });
  }
  const parsed = safeParseRoboticsProject(robot);
  if (!parsed.success) {
    return Response.json({
      error: "Robot model is invalid for CAD export.",
      details: parsed.issues.slice(0, 8).map((issue) => `${issue.path}: ${issue.message}`),
    }, { status: 400 });
  }
  try {
    const result = await buildRobotCadPackage(parsed.data);
    const bytes = result.zipBytes;
    const bodyBytes = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    return new Response(bodyBytes, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${result.fileName}"`,
        "Cache-Control": "no-store",
        "X-Cirkitra-Cad-Parts": String(result.partCount),
        "X-Cirkitra-Cad-Mass-Kg": String(result.manifest.totalMassKg),
        "X-Cirkitra-Cad-Engine": result.manifest.engine,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "CAD generation failed.";
    return Response.json({ error: message }, { status: 422 });
  }
}
