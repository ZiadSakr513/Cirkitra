import type { CircuitProject } from "../../circuit/types.ts";
import type { RoboticsProject } from "../schema.ts";
import {
  ROBOT_GENERATION_MAX_OUTPUT_TOKENS,
  ROBOT_GENERATION_MAX_REPAIR_ATTEMPTS,
  buildRobotOutputSchema,
  buildRobotUserContent,
  robotRepairInstructions,
  robotSystemInstruction,
} from "./design.ts";
import type {
  GripperRequirement,
  RobotMotorComponent,
  RobotServoComponent,
  RobotStepperComponent,
} from "./decision.ts";
import {
  validateGeneratedRobot,
  type RobotProbe,
} from "./validate.ts";

export interface RobotJsonRequest {
  systemInstruction: string;
  userContent: string;
  responseSchema: unknown;
  maxOutputTokens: number;
  stageLabel: string;
  repairAttempt: number;
}

export type RobotJsonProviderResult =
  | { kind: "content"; content: string }
  | { kind: "truncated" }
  | { kind: "failed"; message: string; details?: string[] };

export type RobotJsonProvider = (request: RobotJsonRequest) => Promise<RobotJsonProviderResult>;

export interface RobotGenerationOptions {
  prompt: string;
  circuitProject: CircuitProject;
  action: "generate" | "edit";
  reason: string;
  gripperRequirement: GripperRequirement;
  servoComponents: readonly RobotServoComponent[];
  motorComponents?: readonly RobotMotorComponent[];
  stepperComponents?: readonly RobotStepperComponent[];
  previousRobot?: RoboticsProject;
  /** Validation failures from the kept robot so the first edit request already repairs them. */
  priorValidationIssues?: string[];
  provider: RobotJsonProvider;
  probe?: RobotProbe;
  skipPhysicsProbe?: boolean;
  maxRepairAttempts?: number;
  onProgress?: (stage: "robot" | "repairing", detail: string) => void;
}

export type RobotGenerationResult =
  | {
      ok: true;
      robot: RoboticsProject;
      explanation: string;
      warnings: string[];
      attempts: number;
    }
  | {
      ok: false;
      reason: "provider" | "truncated" | "validation";
      message: string;
      issues: string[];
      attempts: number;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRobotJson(content: string): unknown {
  const trimmed = content.replace(/^\uFEFF/, "").trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  try {
    return JSON.parse(candidate) as unknown;
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(candidate.slice(start, end + 1)) as unknown;
    throw new Error("Response did not contain a valid JSON object.");
  }
}

function parseRobotEnvelope(content: string):
  | { ok: true; robot: unknown; explanation: string; warnings: string[] }
  | { ok: false; issues: string[] } {
  let parsed: unknown;
  try {
    parsed = parseRobotJson(content);
  } catch (error) {
    return {
      ok: false,
      issues: [`response invalid_json: ${error instanceof Error ? error.message : String(error)}`],
    };
  }
  if (!isRecord(parsed)) return { ok: false, issues: ["response must be a JSON object with a robot field."] };
  if (!isRecord(parsed.robot)) return { ok: false, issues: ["response.robot is required and must be a robot object."] };
  const explanation = typeof parsed.explanation === "string" ? parsed.explanation.trim().slice(0, 2_000) : "";
  const warnings = Array.isArray(parsed.warnings)
    ? parsed.warnings.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, 8)
    : [];
  return { ok: true, robot: parsed.robot, explanation, warnings };
}

/**
 * Provider-agnostic robot generation with deterministic validation and up to
 * three repair attempts. All failures are returned as values so the circuit
 * generation flow can keep its circuit result.
 */
export async function generateRobotForCircuit(options: RobotGenerationOptions): Promise<RobotGenerationResult> {
  const maxRepairs = options.maxRepairAttempts ?? ROBOT_GENERATION_MAX_REPAIR_ATTEMPTS;
  const systemInstruction = robotSystemInstruction();
  const responseSchema = buildRobotOutputSchema(options.servoComponents, options.motorComponents ?? [], options.stepperComponents ?? []);
  const baseContent = {
    prompt: options.prompt,
    mode: options.action === "edit" ? "edit" as const : "generate" as const,
    reason: options.reason,
    gripperRequirement: options.gripperRequirement,
    servoComponents: options.servoComponents,
    ...(options.motorComponents ? { motorComponents: options.motorComponents } : {}),
    ...(options.stepperComponents ? { stepperComponents: options.stepperComponents } : {}),
    ...(options.previousRobot ? { previousRobot: options.previousRobot } : {}),
    ...(options.priorValidationIssues && options.priorValidationIssues.length > 0
      ? { priorValidationIssues: options.priorValidationIssues.slice(0, 30) }
      : {}),
  };
  let userContent = buildRobotUserContent(baseContent);
  let rejectedResponse = "";
  let lastIssues: string[] = [];
  let lastFailure: Extract<RobotGenerationResult, { ok: false }> | null = null;

  for (let attempt = 0; attempt <= maxRepairs; attempt += 1) {
    if (attempt === 0) {
      options.onProgress?.(
        "robot",
        options.action === "edit"
          ? "Updating the 3D robot mechanics and servo bindings."
          : "Designing the 3D robot mechanics and servo bindings.",
      );
    } else {
      options.onProgress?.("repairing", `Repairing the 3D robot design (${attempt}/${maxRepairs}).`);
    }

    let response: RobotJsonProviderResult;
    try {
      response = await options.provider({
        systemInstruction,
        userContent,
        responseSchema,
        maxOutputTokens: ROBOT_GENERATION_MAX_OUTPUT_TOKENS,
        stageLabel: "robot-design",
        repairAttempt: attempt,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        reason: "provider",
        message: `Robot design provider failed: ${message}`,
        issues: [],
        attempts: attempt + 1,
      };
    }

    if (response.kind === "failed") {
      return {
        ok: false,
        reason: "provider",
        message: response.message || "The 3D robot design service was unavailable.",
        issues: response.details ?? [],
        attempts: attempt + 1,
      };
    }
    if (response.kind === "truncated") {
      return {
        ok: false,
        reason: "truncated",
        message: "The 3D robot design response reached the model output limit.",
        issues: [],
        attempts: attempt + 1,
      };
    }

    const envelope = parseRobotEnvelope(response.content);
    rejectedResponse = response.content.slice(0, 24_000);
    if (!envelope.ok) {
      lastIssues = envelope.issues;
      lastFailure = {
        ok: false,
        reason: "validation",
        message: `The 3D robot design did not pass validation after ${maxRepairs} repair attempt${maxRepairs === 1 ? "" : "s"}.`,
        issues: lastIssues,
        attempts: attempt + 1,
      };
    } else {
      const validation = await validateGeneratedRobot(envelope.robot, {
        circuitProject: options.circuitProject,
        prompt: options.prompt,
        probe: options.probe,
        skipPhysicsProbe: options.skipPhysicsProbe,
      });
      if (validation.ok) {
        return {
          ok: true,
          robot: validation.robot,
          explanation: envelope.explanation,
          warnings: [...new Set([...envelope.warnings, ...validation.warnings])].slice(0, 8),
          attempts: attempt + 1,
        };
      }
      lastIssues = validation.issues;
      lastFailure = {
        ok: false,
        reason: "validation",
        message: `The 3D robot design did not pass validation after ${maxRepairs} repair attempt${maxRepairs === 1 ? "" : "s"}.`,
        issues: lastIssues,
        attempts: attempt + 1,
      };
    }

    if (attempt >= maxRepairs) break;
    userContent = buildRobotUserContent({
      ...baseContent,
      repair: {
        attempt: attempt + 1,
        maxAttempts: maxRepairs,
        issues: lastIssues,
        instructions: robotRepairInstructions(lastIssues),
        rejectedResponse,
      },
    });
  }

  return lastFailure ?? {
    ok: false,
    reason: "validation",
    message: "The 3D robot design did not pass validation.",
    issues: lastIssues,
    attempts: maxRepairs + 1,
  };
}
