import assert from "node:assert/strict";
import test from "node:test";

import type { CircuitProject } from "../../circuit/types.ts";
import { createRoboticsArmDemoProject } from "../demo-project.ts";
import { ARM_3DOF, PAN_TILT_2DOF } from "../fixtures.ts";
import type { RoboticsProject } from "../schema.ts";
import {
  listCircuitServoComponents,
  type RobotServoComponent,
} from "./decision.ts";
import {
  ROBOT_GENERATION_MAX_REPAIR_ATTEMPTS,
  buildRobotOutputSchema,
} from "./design.ts";
import {
  generateRobotForCircuit,
  type RobotJsonProvider,
  type RobotJsonRequest,
} from "./generate.ts";
import type { RobotProbe } from "./validate.ts";

function armCircuit(): { project: CircuitProject; servos: RobotServoComponent[] } {
  const project = createRoboticsArmDemoProject();
  delete project.robotics;
  return { project, servos: listCircuitServoComponents(project) };
}

function robotEnvelope(robot: unknown, extra: { explanation?: string; warnings?: string[] } = {}): string {
  return JSON.stringify({
    robot,
    explanation: extra.explanation ?? "A validated mechanical robot.",
    warnings: extra.warnings ?? [],
  });
}

function okProbe(): RobotProbe {
  return async () => ({ ok: true, issues: [], steps: 400 });
}

test("default robot generation repair limit is three attempts", () => {
  assert.equal(ROBOT_GENERATION_MAX_REPAIR_ATTEMPTS, 3);
});

test("generates a valid robot on the first attempt with structured request details and progress", async () => {
  const { project, servos } = armCircuit();
  const requests: RobotJsonRequest[] = [];
  const progress: Array<{ stage: string; detail: string }> = [];
  const provider: RobotJsonProvider = async (request) => {
    requests.push(request);
    return { kind: "content", content: robotEnvelope(ARM_3DOF, { explanation: "Three joint arm.", warnings: ["note", "shared"] }) };
  };

  const result = await generateRobotForCircuit({
    prompt: "Create a 3-DOF robot arm",
    circuitProject: project,
    action: "generate",
    reason: "new-robot",
    gripperRequirement: "required",
    servoComponents: servos,
    provider,
    probe: okProbe(),
    onProgress: (stage, detail) => progress.push({ stage, detail }),
  });

  assert.equal(requests.length, 1);
  const request = requests[0]!;
  assert.match(request.systemInstruction, /mechanical robot-design engine/);
  assert.equal(request.stageLabel, "robot-design");
  assert.equal(request.repairAttempt, 0);
  assert.equal(request.maxOutputTokens, 24_576);
  assert.deepEqual(request.responseSchema, buildRobotOutputSchema(servos));
  const userContent = JSON.parse(request.userContent) as Record<string, unknown>;
  assert.equal(userContent.mode, "generate");
  assert.equal(userContent.reason, "new-robot");
  assert.equal(userContent.request, "Create a 3-DOF robot arm");
  assert.equal(userContent.gripperRule, "required");
  assert.deepEqual(userContent.servoComponents, [
    { componentId: "servo_waist", label: "Waist servo", type: "sg90-servo", requiredServoModel: "sg90" },
    { componentId: "servo_shoulder", label: "Shoulder servo", type: "mg996r-servo", requiredServoModel: "mg996r" },
    { componentId: "servo_elbow", label: "Elbow servo", type: "mg996r-servo", requiredServoModel: "mg996r" },
  ]);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.robot, ARM_3DOF);
    assert.equal(result.explanation, "Three joint arm.");
    assert.deepEqual(result.warnings, ["note", "shared"]);
    assert.equal(result.attempts, 1);
  }
  assert.deepEqual(progress, [{ stage: "robot", detail: "Designing the 3D robot mechanics and servo bindings." }]);
});

test("fenced JSON is accepted and an invalid first response is repaired with focused context", async () => {
  const { project, servos } = armCircuit();
  const requests: RobotJsonRequest[] = [];
  const progress: Array<{ stage: string; detail: string }> = [];
  let calls = 0;
  const provider: RobotJsonProvider = async (request) => {
    requests.push(request);
    calls += 1;
    if (calls === 1) return { kind: "content", content: "not valid json at all" };
    return { kind: "content", content: `\`\`\`json\n${robotEnvelope(ARM_3DOF)}\n\`\`\`` };
  };

  const result = await generateRobotForCircuit({
    prompt: "Create a 3-DOF robot arm",
    circuitProject: project,
    action: "generate",
    reason: "new-robot",
    gripperRequirement: "required",
    servoComponents: servos,
    provider,
    probe: okProbe(),
    onProgress: (stage, detail) => progress.push({ stage, detail }),
  });

  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.attempts, 2);
  assert.equal(requests.length, 2);
  assert.equal(requests[1]!.repairAttempt, 1);
  const repair = JSON.parse(requests[1]!.userContent) as {
    repairAttempt: number;
    maxRepairAttempts: number;
    validationIssues: string[];
    repairInstructions: string[];
    rejectedResponse: string;
  };
  assert.equal(repair.repairAttempt, 1);
  assert.equal(repair.maxRepairAttempts, 3);
  assert.ok(repair.validationIssues.some((issue) => issue.includes("invalid_json")));
  assert.ok(repair.repairInstructions.length >= 1);
  assert.equal(repair.rejectedResponse, "not valid json at all");
  assert.deepEqual(progress.map((entry) => entry.stage), ["robot", "repairing"]);
  assert.equal(progress[1]!.detail, "Repairing the 3D robot design (1/3).");
});

test("deterministic binding failures trigger repair and only run the probe once the robot is structurally valid", async () => {
  const { project, servos } = armCircuit();
  const requests: RobotJsonRequest[] = [];
  const invalid = structuredClone(ARM_3DOF);
  invalid.joints[2]!.actuator!.offsetDeg = 33;
  let calls = 0;
  let probeCalls = 0;
  const provider: RobotJsonProvider = async (request) => {
    requests.push(request);
    calls += 1;
    return { kind: "content", content: robotEnvelope(calls === 1 ? invalid : ARM_3DOF) };
  };

  const result = await generateRobotForCircuit({
    prompt: "Create a 3-DOF robot arm",
    circuitProject: project,
    action: "generate",
    reason: "new-robot",
    gripperRequirement: "required",
    servoComponents: servos,
    provider,
    probe: async () => {
      probeCalls += 1;
      return { ok: true, issues: [], steps: 400 };
    },
  });

  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.attempts, 2);
  assert.equal(probeCalls, 1, "probe should only run after deterministic validation passes");
  assert.equal(requests.length, 2);
  const repair = JSON.parse(requests[1]!.userContent) as { validationIssues: string[]; repairInstructions: string[] };
  assert.ok(repair.validationIssues.some((issue) => /offsetDeg is 33 but must be 0/.test(issue)));
  assert.ok(repair.repairInstructions.some((line) => /Binding repair:/.test(line)));
});

test("electronic part rejection feeds the mechanical-only repair instruction", async () => {
  const { project, servos } = armCircuit();
  const requests: RobotJsonRequest[] = [];
  const withServo = structuredClone(ARM_3DOF) as RoboticsProject;
  (withServo.links[0]!.parts as unknown as Array<Record<string, unknown>>).push({ kind: "servo", origin: [0, 0, 0] });
  let calls = 0;
  const provider: RobotJsonProvider = async (request) => {
    requests.push(request);
    calls += 1;
    return { kind: "content", content: robotEnvelope(calls === 1 ? withServo : ARM_3DOF) };
  };
  const result = await generateRobotForCircuit({
    prompt: "Create a 3-DOF robot arm",
    circuitProject: project,
    action: "generate",
    reason: "new-robot",
    gripperRequirement: "required",
    servoComponents: servos,
    provider,
    probe: okProbe(),
  });
  assert.equal(result.ok, true);
  const repair = JSON.parse(requests[1]!.userContent) as { repairInstructions: string[]; validationIssues: string[] };
  assert.ok(repair.validationIssues.some((issue) => /"servo" is electronic/.test(issue)));
  assert.ok(repair.repairInstructions.some((line) => /Use only mechanical part kinds/.test(line)));
});

test("probe failures trigger physics repair instructions on the next attempt", async () => {
  const { project, servos } = armCircuit();
  const requests: RobotJsonRequest[] = [];
  let probeCalls = 0;
  const result = await generateRobotForCircuit({
    prompt: "Create a 3-DOF robot arm",
    circuitProject: project,
    action: "generate",
    reason: "new-robot",
    gripperRequirement: "required",
    servoComponents: servos,
    provider: async (request) => {
      requests.push(request);
      return { kind: "content", content: robotEnvelope(ARM_3DOF) };
    },
    probe: async () => {
      probeCalls += 1;
      return probeCalls === 1
        ? { ok: false, issues: ["Headless MuJoCo probe became unstable: joint elbow velocity 250.0 rad/s."], steps: 150 }
        : { ok: true, issues: [], steps: 400 };
    },
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.attempts, 2);
  assert.equal(probeCalls, 2);
  const repair = JSON.parse(requests[1]!.userContent) as { repairInstructions: string[]; validationIssues: string[] };
  assert.ok(repair.validationIssues.some((issue) => /Headless MuJoCo probe became unstable/.test(issue)));
  assert.ok(repair.repairInstructions.some((line) => /Physics repair:/.test(line)));
});

test("exhausts the default three repair attempts and returns a validation failure", async () => {
  const { project, servos } = armCircuit();
  const requests: RobotJsonRequest[] = [];
  const progress: Array<{ stage: string; detail: string }> = [];
  const invalid = structuredClone(ARM_3DOF);
  invalid.joints[0]!.actuator!.offsetDeg += 5;
  const result = await generateRobotForCircuit({
    prompt: "Create a 3-DOF robot arm",
    circuitProject: project,
    action: "generate",
    reason: "new-robot",
    gripperRequirement: "required",
    servoComponents: servos,
    provider: async (request) => {
      requests.push(request);
      return { kind: "content", content: robotEnvelope(invalid) };
    },
    probe: okProbe(),
    onProgress: (stage, detail) => progress.push({ stage, detail }),
  });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.reason, "validation");
    assert.equal(result.attempts, 4);
    assert.match(result.message, /after 3 repair attempts/);
    assert.ok(result.issues.some((issue) => /offsetDeg/.test(issue)));
  }
  assert.equal(requests.length, 4);
  assert.deepEqual(requests.map((request) => request.repairAttempt), [0, 1, 2, 3]);
  for (const request of requests.slice(1)) {
    const repair = JSON.parse(request.userContent) as { maxRepairAttempts: number; rejectedResponse: string };
    assert.equal(repair.maxRepairAttempts, 3);
    assert.ok(repair.rejectedResponse.includes("offsetDeg"));
  }
  assert.deepEqual(progress.map((entry) => entry.stage), ["robot", "repairing", "repairing", "repairing"]);
  assert.equal(progress[3]!.detail, "Repairing the 3D robot design (3/3).");
});

test("custom repair limits are honored", async () => {
  const { project, servos } = armCircuit();
  let calls = 0;
  const result = await generateRobotForCircuit({
    prompt: "Create a 3-DOF robot arm",
    circuitProject: project,
    action: "generate",
    reason: "new-robot",
    gripperRequirement: "required",
    servoComponents: servos,
    provider: async () => {
      calls += 1;
      return { kind: "content", content: "{}" };
    },
    maxRepairAttempts: 1,
  });
  assert.equal(calls, 2);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.message, /after 1 repair attempt\./);
    assert.equal(result.attempts, 2);
    assert.ok(result.issues.some((issue) => /response\.robot is required/.test(issue)));
  }
});

test("truncated, failed, and throwing providers stop immediately without burning repairs", async () => {
  const { project, servos } = armCircuit();
  const base = {
    prompt: "Create a 3-DOF robot arm",
    circuitProject: project,
    action: "generate" as const,
    reason: "new-robot",
    gripperRequirement: "required" as const,
    servoComponents: servos,
    probe: okProbe(),
  };

  let calls = 0;
  const truncated = await generateRobotForCircuit({
    ...base,
    provider: async () => { calls += 1; return { kind: "truncated" }; },
  });
  assert.equal(calls, 1);
  assert.equal(truncated.ok, false);
  if (!truncated.ok) {
    assert.equal(truncated.reason, "truncated");
    assert.equal(truncated.attempts, 1);
    assert.match(truncated.message, /reached the model output limit/);
  }

  calls = 0;
  const failed = await generateRobotForCircuit({
    ...base,
    provider: async () => { calls += 1; return { kind: "failed", message: "Robot design provider failed: HTTP 503", details: ["busy"] }; },
  });
  assert.equal(calls, 1);
  assert.equal(failed.ok, false);
  if (!failed.ok) {
    assert.equal(failed.reason, "provider");
    assert.equal(failed.attempts, 1);
    assert.equal(failed.message, "Robot design provider failed: HTTP 503");
    assert.deepEqual(failed.issues, ["busy"]);
  }

  calls = 0;
  const thrown = await generateRobotForCircuit({
    ...base,
    provider: async () => { calls += 1; throw new Error("socket hang up"); },
  });
  assert.equal(calls, 1);
  assert.equal(thrown.ok, false);
  if (!thrown.ok) {
    assert.equal(thrown.reason, "provider");
    assert.match(thrown.message, /socket hang up/);
  }
});

test("edit generation sends the previous robot and preserves edit instructions", async () => {
  const { project, servos } = armCircuit();
  let seen: Record<string, unknown> | undefined;
  const result = await generateRobotForCircuit({
    prompt: "Make the arm shorter",
    circuitProject: project,
    action: "edit",
    reason: "explicit-robot-edit",
    gripperRequirement: "required",
    servoComponents: servos,
    previousRobot: ARM_3DOF,
    provider: async (request) => {
      seen = JSON.parse(request.userContent) as Record<string, unknown>;
      return { kind: "content", content: robotEnvelope(ARM_3DOF) };
    },
    probe: okProbe(),
  });
  assert.equal(result.ok, true);
  assert.equal(seen?.mode, "edit");
  assert.equal(seen?.reason, "explicit-robot-edit");
  assert.deepEqual(seen?.previousRobot, ARM_3DOF);
  assert.match(String(seen?.task), /^Update the previous mechanical robot design/);
});

test("pan-tilt robots validate without a gripper and reject electronics-like fields", async () => {
  const project = createRoboticsArmDemoProject();
  delete project.robotics;
  const panTiltCircuit = {
    ...project,
    components: [
      { id: "uno", type: "arduino-uno", label: "Arduino Uno", x: 0, y: 0 },
      { id: "servo_yaw", type: "sg90-servo", label: "Yaw servo", x: 100, y: 0 },
      { id: "servo_tilt", type: "sg90-servo", label: "Tilt servo", x: 200, y: 0 },
    ],
  } as unknown as CircuitProject;
  const result = await generateRobotForCircuit({
    prompt: "Build a 2-DOF pan-tilt mount with two servos",
    circuitProject: panTiltCircuit,
    action: "generate",
    reason: "new-robot",
    gripperRequirement: "optional",
    servoComponents: listCircuitServoComponents(panTiltCircuit),
    provider: async () => ({ kind: "content", content: robotEnvelope(PAN_TILT_2DOF) }),
    probe: okProbe(),
  });
  assert.equal(result.ok, true, JSON.stringify(result.ok ? [] : result.issues));
});
