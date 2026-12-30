import assert from "node:assert/strict";
import test from "node:test";

import type { CircuitProject } from "../circuit/types.ts";
import {
  ARM_3DOF,
  ARM_4DOF_GRIPPER,
  cloneRobotFixture,
  LEGACY_GEOMETRY_ROBOT,
  PAN_TILT_2DOF,
} from "./fixtures.ts";
import {
  configureRoboticsGenerationTestLimitsForTests,
  decideRoboticsGeneration,
  generateRoboticsProject,
  generatedRobotEndEffectorIssues,
  generatedRobotVisualIssues,
  gripperExpectationForPrompt,
  hasRoboticsIntent,
  ROBOTICS_RESPONSE_SCHEMA,
  roboticsSystemInstruction,
  validateRoboticsBinding,
} from "./generation.ts";

function panTiltProject(code: string): CircuitProject {
  return {
    schemaVersion: 1,
    id: "gen-fixture",
    name: "Pan Tilt",
    description: "",
    board: "arduino-uno",
    components: [
      { id: "uno", type: "arduino-uno", label: "Arduino Uno", x: 0, y: 0 },
      { id: "servo1", type: "sg90-servo", label: "Pan servo", x: 300, y: 0, properties: { angle: 90 } },
      { id: "servo2", type: "sg90-servo", label: "Tilt servo", x: 300, y: 150, properties: { angle: 90 } },
      { id: "pot", type: "potentiometer", label: "Pot", x: 80, y: 300, properties: { value: 50, resistance: 10000 } },
    ],
    connections: [
      { id: "w1", from: { componentId: "servo1", pin: "VCC" }, to: { componentId: "uno", pin: "5V" } },
      { id: "w2", from: { componentId: "servo1", pin: "GND" }, to: { componentId: "uno", pin: "GND" } },
      { id: "w3", from: { componentId: "servo1", pin: "SIG" }, to: { componentId: "uno", pin: "D9" } },
      { id: "w4", from: { componentId: "servo2", pin: "VCC" }, to: { componentId: "uno", pin: "5V" } },
      { id: "w5", from: { componentId: "servo2", pin: "GND" }, to: { componentId: "uno", pin: "GND2" } },
      { id: "w6", from: { componentId: "servo2", pin: "SIG" }, to: { componentId: "uno", pin: "D10" } },
      { id: "w7", from: { componentId: "pot", pin: "VCC" }, to: { componentId: "uno", pin: "5V" } },
      { id: "w8", from: { componentId: "pot", pin: "GND" }, to: { componentId: "uno", pin: "GND3" } },
      { id: "w9", from: { componentId: "pot", pin: "SIG" }, to: { componentId: "uno", pin: "A0" } },
    ],
    code,
  };
}

const PAN_TILT_CODE = `#include <Servo.h>
Servo pan;
Servo tilt;
void setup() {
  pan.attach(9);
  tilt.attach(10);
}
void loop() {
  int v = analogRead(A0);
  int a = map(v, 0, 1023, 30, 150);
  pan.write(a);
  tilt.write(180 - a);
  delay(20);
}
`;

function fourServoProject(code: string): CircuitProject {
  const servoIds = ["servo1", "servo2", "servo3", "servo4"];
  const pins = ["D9", "D10", "D11", "D12"];
  const gnds = ["GND", "GND2", "GND3", "GND"];
  return {
    schemaVersion: 1,
    id: "gen-fixture-4",
    name: "Four servo arm",
    description: "",
    board: "arduino-uno",
    components: [
      { id: "uno", type: "arduino-uno", label: "Arduino Uno", x: 0, y: 0 },
      ...servoIds.map((id, index) => ({ id, type: "sg90-servo", label: `Servo ${index + 1}`, x: 300, y: index * 120, properties: { angle: 90 } })),
    ],
    connections: servoIds.flatMap((id, index) => [
      { id: `${id}-vcc`, from: { componentId: id, pin: "VCC" }, to: { componentId: "uno", pin: "5V" } },
      { id: `${id}-gnd`, from: { componentId: id, pin: "GND" }, to: { componentId: "uno", pin: gnds[index] } },
      { id: `${id}-sig`, from: { componentId: id, pin: "SIG" }, to: { componentId: "uno", pin: pins[index] } },
    ]),
    code,
  };
}

const FOUR_SERVO_CODE = `#include <Servo.h>
Servo s1;
Servo s2;
Servo s3;
Servo s4;
void setup() {
  s1.attach(9);
  s2.attach(10);
  s3.attach(11);
  s4.attach(12);
}
void loop() {
  s1.write(90);
  s2.write(90);
  s3.write(90);
  s4.write(90);
  delay(20);
}
`;

function geminiPayload(content: unknown, usage = { promptTokenCount: 100, candidatesTokenCount: 50 }) {
  return {
    candidates: [{
      content: { parts: [{ text: typeof content === "string" ? content : JSON.stringify(content) }] },
      finishReason: "STOP",
    }],
    usageMetadata: usage,
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

test("hasRoboticsIntent recognizes mechanism requests and ignores plain circuits", () => {
  for (const prompt of [
    "Build a 3-DOF robot arm with 3 servos and a button",
    "Create a 2-DOF pan-tilt camera mount with two servos",
    "Make a robotic arm with a gripper controlled by a potentiometer",
    "Build a pan tilt gimbal using servos",
    "Design a servo mechanism that waves",
    "Build a robot arm using 4 servos",
  ]) {
    assert.equal(hasRoboticsIntent(prompt), true, prompt);
  }
  for (const prompt of [
    "Blink an LED every second",
    "Read temperature with a DHT22 and show it on an OLED",
    "Control a fan with a temperature sensor",
    "Sweep a servo back and forth",
    "Build a traffic light with 3 LEDs",
  ]) {
    assert.equal(hasRoboticsIntent(prompt), false, prompt);
  }
});

test("decideRoboticsGeneration: intent + servos runs; no intent skips", () => {
  const project = panTiltProject(PAN_TILT_CODE);
  const run = decideRoboticsGeneration({ prompt: "Build a 2-DOF pan-tilt with two servos", project, mode: "create" });
  assert.equal(run.run, true);
  if (run.run) assert.equal(run.reason, "requested");

  const skip = decideRoboticsGeneration({ prompt: "Blink an LED", project, mode: "create" });
  assert.equal(skip.run, false);
  if (!skip.run) assert.equal(skip.reason, "no-intent");
});

test("decideRoboticsGeneration: robot intent without any servo warns and skips", () => {
  const project = panTiltProject(PAN_TILT_CODE);
  project.components = project.components.filter((component) => !component.type.includes("servo"));
  project.connections = project.connections.filter((wire) => !wire.id.startsWith("w1") && !wire.id.startsWith("w2") && !wire.id.startsWith("w3") && !wire.id.startsWith("w4") && !wire.id.startsWith("w5") && !wire.id.startsWith("w6"));
  const decision = decideRoboticsGeneration({ prompt: "Build a robot arm with servos", project, mode: "create" });
  assert.equal(decision.run, false);
  if (!decision.run) {
    assert.equal(decision.reason, "intent-without-servos");
    assert.match(decision.warning ?? "", /servo component/i);
  }
});

test("decideRoboticsGeneration: edits keep, regenerate, or repair bindings per rules", () => {
  const before = panTiltProject(PAN_TILT_CODE);
  const robotics = cloneRobotFixture(PAN_TILT_2DOF);

  // Unrelated edit with intact bindings → keep existing, no call.
  const afterUnrelated = panTiltProject(PAN_TILT_CODE);
  const keep = decideRoboticsGeneration({
    prompt: "Change the LED on pin 13",
    project: afterUnrelated,
    mode: "edit",
    previousProject: before,
    previousRobotics: robotics,
  });
  assert.equal(keep.run, false);
  if (!keep.run) {
    assert.equal(keep.reason, "keep-existing");
    assert.deepEqual(keep.keepPrevious, robotics);
  }

  // Robotics-intent edit → regenerate with previous context.
  const requested = decideRoboticsGeneration({
    prompt: "Add a gripper joint to the robot arm",
    project: afterUnrelated,
    mode: "edit",
    previousProject: before,
    previousRobotics: robotics,
  });
  assert.equal(requested.run, true);
  if (requested.run) {
    assert.equal(requested.reason, "requested");
    assert.deepEqual(requested.previousRobotics, robotics);
  }

  // Unrelated edit that removes a bound servo → binding repair run.
  const afterRemoval = panTiltProject(PAN_TILT_CODE);
  afterRemoval.components = afterRemoval.components.filter((component) => component.id !== "servo2");
  const repair = decideRoboticsGeneration({
    prompt: "Also rename the project",
    project: afterRemoval,
    mode: "edit",
    previousProject: before,
    previousRobotics: robotics,
  });
  assert.equal(repair.run, true);
  if (repair.run) assert.equal(repair.reason, "binding-repair");

  // Unrelated edit that changes a bound servo's type → binding repair run.
  const afterType = panTiltProject(PAN_TILT_CODE);
  afterType.components = afterType.components.map((component) => component.id === "servo1" ? { ...component, type: "servo" } : component);
  const typeRepair = decideRoboticsGeneration({
    prompt: "Also rename the project",
    project: afterType,
    mode: "edit",
    previousProject: before,
    previousRobotics: robotics,
  });
  assert.equal(typeRepair.run, true);

  // Edit removing all servos while bindings break → keep previous + warning.
  const afterNoServos = panTiltProject(PAN_TILT_CODE);
  afterNoServos.components = afterNoServos.components.filter((component) => !component.type.includes("servo"));
  const noneLeft = decideRoboticsGeneration({
    prompt: "Remove the motors",
    project: afterNoServos,
    mode: "edit",
    previousProject: before,
    previousRobotics: robotics,
  });
  assert.equal(noneLeft.run, false);
  if (!noneLeft.run) {
    assert.equal(noneLeft.reason, "no-servos");
    assert.deepEqual(noneLeft.keepPrevious, robotics);
    assert.ok(noneLeft.warning);
  }
});

test("validateRoboticsBinding passes for valid archetypes and reports specific defects", () => {
  const panProject = panTiltProject(PAN_TILT_CODE);
  assert.deepEqual(validateRoboticsBinding(PAN_TILT_2DOF, panProject), []);

  const fourProject = fourServoProject(FOUR_SERVO_CODE);
  assert.deepEqual(validateRoboticsBinding(ARM_4DOF_GRIPPER, fourProject), []);

  const missingActuator = cloneRobotFixture(PAN_TILT_2DOF);
  delete missingActuator.joints[0].actuator;
  const unboundIssues = validateRoboticsBinding(missingActuator, panProject, { probe: false });
  assert.ok(unboundIssues.some((issue) => /no actuator binding/.test(issue)));

  const unknown = cloneRobotFixture(PAN_TILT_2DOF);
  unknown.joints[0].actuator!.componentId = "missing";
  assert.ok(validateRoboticsBinding(unknown, panProject, { probe: false }).some((issue) => /unknown componentId/.test(issue)));

  const nonServo = cloneRobotFixture(PAN_TILT_2DOF);
  nonServo.joints[0].actuator!.componentId = "pot";
  assert.ok(validateRoboticsBinding(nonServo, panProject, { probe: false }).some((issue) => /not a servo/.test(issue)));

  const duplicate = cloneRobotFixture(PAN_TILT_2DOF);
  duplicate.joints[1].actuator!.componentId = "servo1";
  assert.ok(validateRoboticsBinding(duplicate, panProject, { probe: false }).some((issue) => /bound by both/.test(issue)));

  const unwiredProject = panTiltProject(PAN_TILT_CODE);
  unwiredProject.connections = unwiredProject.connections.filter((wire) => wire.id !== "w6");
  assert.ok(validateRoboticsBinding(PAN_TILT_2DOF, unwiredProject, { probe: false }).some((issue) => /no wired SIG/.test(issue)));

  // Probe: a sketch that only attaches servo1 on D9 leaves tilt unattached.
  const oneAttached = panTiltProject(`#include <Servo.h>
Servo pan;
void setup() { pan.attach(9); pan.write(90); }
void loop() { delay(20); }
`);
  const probeIssues = validateRoboticsBinding(PAN_TILT_2DOF, oneAttached);
  assert.ok(probeIssues.some((issue) => /not attached by the sketch/.test(issue) && issue.includes("servo2")));

  // Empty joint list is rejected.
  const noJoints = { ...cloneRobotFixture(PAN_TILT_2DOF), joints: [] };
  assert.ok(validateRoboticsBinding(noJoints, panProject).some((issue) => /at least one joint/.test(issue)));
});

test("generateRoboticsProject returns valid bound robotics on first attempt and reports usage", async () => {
  const project = panTiltProject(PAN_TILT_CODE);
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const usage: Array<[number, number]> = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return jsonResponse(geminiPayload(PAN_TILT_2DOF, { promptTokenCount: 321, candidatesTokenCount: 123 }));
  }) as typeof fetch;

  const result = await generateRoboticsProject({
    prompt: "Build a 2-DOF pan-tilt with two servos",
    project,
    model: "gemini-3.5-flash-lite",
    apiKey: "test-key",
    fetchImpl,
    onProviderUsage: (input, output) => usage.push([input, output]),
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.robotics, PAN_TILT_2DOF);
    assert.deepEqual(result.repairs, []);
  }
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /gemini-3\.5-flash-lite:generateContent$/);
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers["x-goog-api-key"], "test-key");
  const body = JSON.parse(String(calls[0].init.body)) as { contents: Array<{ parts: Array<{ text: string }> }>; generationConfig: { responseJsonSchema: unknown; responseMimeType: string } };
  assert.equal(body.generationConfig.responseMimeType, "application/json");
  assert.ok(body.generationConfig.responseJsonSchema);
  const userPayload = JSON.parse(body.contents[0].parts[0].text) as { circuit: { servoComponents: Array<{ componentId: string }> } };
  assert.deepEqual(userPayload.circuit.servoComponents.map((servo) => servo.componentId), ["servo1", "servo2"]);
  assert.deepEqual(usage, [[321, 123]]);
});

test("generateRoboticsProject repairs an invalid binding and succeeds on retry", async () => {
  const project = panTiltProject(PAN_TILT_CODE);
  const bad = cloneRobotFixture(PAN_TILT_2DOF);
  bad.joints[1].actuator!.componentId = "does_not_exist";
  let call = 0;
  const bodies: string[] = [];
  const progress: string[] = [];
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    call += 1;
    bodies.push(String(init?.body));
    return jsonResponse(geminiPayload(call === 1 ? bad : PAN_TILT_2DOF));
  }) as typeof fetch;

  const result = await generateRoboticsProject({
    prompt: "Build a pan-tilt robot",
    project,
    model: "gemini-3.5-flash-lite",
    apiKey: "k",
    fetchImpl,
    onProgress: (detail) => progress.push(detail),
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.ok(result.repairs.length >= 1);
    assert.ok(result.repairs.some((issue) => /unknown componentId/.test(issue)));
  }
  assert.equal(call, 2);
  assert.match(bodies[1], /validationIssues/);
  assert.match(bodies[1], /unknown componentId/);
  assert.ok(progress.some((detail) => /Repairing the 3D robot model \(1\//.test(detail)));
});

test("generateRoboticsProject repairs invalid JSON and truncated responses", async () => {
  const project = panTiltProject(PAN_TILT_CODE);
  let call = 0;
  const fetchImpl = (async () => {
    call += 1;
    if (call === 1) return jsonResponse(geminiPayload("not json at all"));
    return jsonResponse({ ...geminiPayload(PAN_TILT_2DOF), candidates: [{ content: { parts: [{ text: JSON.stringify(PAN_TILT_2DOF) }] }, finishReason: "MAX_TOKENS" }] });
  }) as typeof fetch;
  // first: invalid JSON; second: MAX_TOKENS; third: valid → needs maxRepairs >= 2 (default is 2)
  let attempts = 0;
  const fetchImpl2 = (async () => {
    attempts += 1;
    if (attempts === 1) return jsonResponse(geminiPayload("not json at all"));
    if (attempts === 2) return jsonResponse({ candidates: [{ content: { parts: [{ text: "{\"schemaVersion\":1}" }] }, finishReason: "MAX_TOKENS" }] });
    return jsonResponse(geminiPayload(PAN_TILT_2DOF));
  }) as typeof fetch;
  void fetchImpl;
  const result = await generateRoboticsProject({
    prompt: "Build a pan-tilt",
    project,
    model: "gemini-3.5-flash-lite",
    apiKey: "k",
    fetchImpl: fetchImpl2,
  });
  assert.equal(result.ok, true);
  assert.equal(attempts, 3);
});

test("generateRoboticsProject fails after bounded repairs with issues", async () => {
  const project = panTiltProject(PAN_TILT_CODE);
  const bad = cloneRobotFixture(PAN_TILT_2DOF);
  bad.joints[0].limits = { minDeg: 50, maxDeg: -50 };
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return jsonResponse(geminiPayload(bad));
  }) as typeof fetch;
  configureRoboticsGenerationTestLimitsForTests({ maxRepairs: 1 });
  try {
    const result = await generateRoboticsProject({
      prompt: "Build a pan-tilt",
      project,
      model: "gemini-3.5-flash-lite",
      apiKey: "k",
      fetchImpl,
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, "invalid");
      assert.ok(result.issues.some((issue) => /minDeg must be less than maxDeg/.test(issue)));
    }
    assert.equal(calls, 2);
  } finally {
    configureRoboticsGenerationTestLimitsForTests(undefined);
  }
});

test("generateRoboticsProject handles provider errors, empty responses, timeouts and over-budget", async () => {
  const project = panTiltProject(PAN_TILT_CODE);
  configureRoboticsGenerationTestLimitsForTests({ maxTransientRetries: 0 });
  try {
    const httpError = await generateRoboticsProject({
      prompt: "robot arm",
      project,
      model: "m",
      apiKey: "k",
      fetchImpl: (async () => jsonResponse({ error: { message: "boom" } }, 500)) as typeof fetch,
    });
    assert.equal(httpError.ok, false);
    if (!httpError.ok) assert.equal(httpError.reason, "provider-error");

    const networkError = await generateRoboticsProject({
      prompt: "robot arm",
      project,
      model: "m",
      apiKey: "k",
      fetchImpl: (async () => { throw new TypeError("fetch failed"); }) as typeof fetch,
    });
    assert.equal(networkError.ok, false);
    if (!networkError.ok) assert.equal(networkError.reason, "provider-error");
  } finally {
    configureRoboticsGenerationTestLimitsForTests(undefined);
  }

  const empty = await generateRoboticsProject({
    prompt: "robot arm",
    project,
    model: "m",
    apiKey: "k",
    fetchImpl: (async () => jsonResponse({ candidates: [{ content: { parts: [{ text: "" }] }, finishReason: "STOP" }] })) as typeof fetch,
  });
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.equal(empty.reason, "invalid");

  let fetchCalls = 0;
  const aborted = await generateRoboticsProject({
    prompt: "robot arm",
    project,
    model: "m",
    apiKey: "k",
    deadline: Date.now() - 1000,
    fetchImpl: (async () => { fetchCalls += 1; return jsonResponse(geminiPayload(PAN_TILT_2DOF)); }) as typeof fetch,
  });
  assert.equal(aborted.ok, false);
  if (!aborted.ok) assert.equal(aborted.reason, "over-budget");
  assert.equal(fetchCalls, 0);

  configureRoboticsGenerationTestLimitsForTests({ callTimeoutMs: 25, maxRepairs: 0 });
  try {
    const timedOut = await generateRoboticsProject({
      prompt: "robot arm",
      project,
      model: "m",
      apiKey: "k",
      fetchImpl: ((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      })) as typeof fetch,
    });
    assert.equal(timedOut.ok, false);
    if (!timedOut.ok) assert.equal(timedOut.reason, "timeout");
  } finally {
    configureRoboticsGenerationTestLimitsForTests(undefined);
  }
});

test("generateRoboticsProject retries transient provider failures such as 503", async () => {
  const project = panTiltProject(PAN_TILT_CODE);
  let calls = 0;
  const progress: string[] = [];
  configureRoboticsGenerationTestLimitsForTests({ maxTransientRetries: 2, retryDelaysMs: [1, 1] });
  try {
    const result = await generateRoboticsProject({
      prompt: "robot arm",
      project,
      model: "m",
      apiKey: "k",
      fetchImpl: (async () => {
        calls += 1;
        if (calls === 1) return jsonResponse({ error: { message: "high demand" } }, 503);
        if (calls === 2) throw new TypeError("fetch failed");
        return jsonResponse(geminiPayload(PAN_TILT_2DOF));
      }) as typeof fetch,
      onProgress: (detail) => progress.push(detail),
    });
    assert.equal(result.ok, true);
    assert.equal(calls, 3);
    assert.ok(progress.some((detail) => /Retrying the 3D robot model/.test(detail)));
  } finally {
    configureRoboticsGenerationTestLimitsForTests(undefined);
  }
});

test("generated robots must use the hardware parts catalog (legacy geometry triggers repair)", async () => {
  const project = panTiltProject(PAN_TILT_CODE);
  const legacy = cloneRobotFixture(LEGACY_GEOMETRY_ROBOT);
  const legacyIssues = validateRoboticsBinding(legacy, project);
  assert.ok(legacyIssues.some((issue) => /no hardware parts/.test(issue)), JSON.stringify(legacyIssues));

  let calls = 0;
  let systemText = "";
  let firstUserContent = "";
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    calls += 1;
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      systemInstruction?: { parts?: Array<{ text?: string }> };
      contents?: Array<{ parts?: Array<{ text?: string }> }>;
    };
    if (calls === 1) {
      systemText = body.systemInstruction?.parts?.[0]?.text ?? "";
      firstUserContent = body.contents?.[0]?.parts?.[0]?.text ?? "{}";
    }
    return jsonResponse(geminiPayload(calls === 1 ? legacy : PAN_TILT_2DOF));
  }) as typeof fetch;

  const result = await generateRoboticsProject({
    prompt: "Build a pan-tilt camera robot",
    project,
    model: "m",
    apiKey: "k",
    fetchImpl,
  });
  assert.equal(result.ok, true);
  assert.equal(calls, 2, "legacy geometry is rejected and repaired into parts");
  if (result.ok) assert.ok(result.repairs.some((issue) => /no hardware parts/.test(issue)));
  assert.match(systemText, /HARDWARE PARTS CATALOG/);
  assert.match(systemText, /angle|plate|bracket/i);
  const userPayload = JSON.parse(firstUserContent) as { referenceArchetypes?: Array<{ model: { links: Array<{ parts?: unknown[] }> } }> };
  assert.ok((userPayload.referenceArchetypes ?? []).length >= 3);
  assert.ok((userPayload.referenceArchetypes ?? []).every((entry) => entry.model.links.every((link) => (link.parts?.length ?? 0) > 0)));
});

test("generated robots reject electronics parts/materials; prompt and schema are mechanical-only", () => {
  const withCamera = cloneRobotFixture(PAN_TILT_2DOF);
  withCamera.links[2].parts = [{ kind: "camera", boardWidth: 0.032, boardHeight: 0.03, lensRadius: 0.011 }];
  const cameraIssues = generatedRobotVisualIssues(withCamera);
  assert.ok(cameraIssues.some((issue) => /legacy part kind "camera"/.test(issue)), JSON.stringify(cameraIssues));

  const withLegacyMaterial = cloneRobotFixture(PAN_TILT_2DOF);
  withLegacyMaterial.links[2].parts = [{ kind: "plate", size: [0.05, 0.05, 0.01], material: "servo-blue" }];
  assert.ok(
    generatedRobotVisualIssues(withLegacyMaterial).some((issue) => /legacy material "servo-blue"/.test(issue)),
  );

  // The mechanical robot fixtures pass the generated-candidate check.
  for (const fixture of [PAN_TILT_2DOF, ARM_4DOF_GRIPPER]) {
    assert.deepEqual(generatedRobotVisualIssues(fixture), [], fixture.name);
  }

  const system = roboticsSystemInstruction();
  assert.match(system, /MECHANICAL HARDWARE PARTS CATALOG/);
  assert.match(system, /PURELY MECHANICAL/);
  assert.match(system, /disc \{ radius/);
  assert.match(system, /strut \{ length/);
  assert.match(system, /link \{ length/);
  assert.doesNotMatch(system, /servoHardware|boardWidth|lensRadius|camera \{|servo housings|horns are added/i);

  const partSchema = JSON.stringify(ROBOTICS_RESPONSE_SCHEMA);
  assert.doesNotMatch(partSchema, /servoHardware|boardWidth|lensRadius/);
  assert.match(partSchema, /"teeth"/);
  const jointSchema = ROBOTICS_RESPONSE_SCHEMA.properties.joints.items.properties as Record<string, unknown>;
  assert.equal("servoHardware" in jointSchema, false);
});

test("assembly checks reject sparse generated models with floating joints or an ungrounded base", () => {
  const sparse = cloneRobotFixture(PAN_TILT_2DOF);
  sparse.links[0].parts = [{ kind: "plate", size: [0.12, 0.12, 0.008] }];
  sparse.links[1].parts = [{ kind: "disc", radius: 0.044 }];
  sparse.links[2].parts = [{ kind: "plate", size: [0.056, 0.052, 0.016], rotationDeg: [0, 90, 0] }];
  const sparseIssues = generatedRobotVisualIssues(sparse);
  assert.ok(sparseIssues.some((issue) => /must rest on the ground plane/.test(issue)), JSON.stringify(sparseIssues));
  assert.ok(sparseIssues.some((issue) => /Joint "yaw".*not supported by parent link "base"/.test(issue)), JSON.stringify(sparseIssues));
  assert.ok(sparseIssues.some((issue) => /Joint "tilt".*not supported by parent link "yaw_stage"/.test(issue)), JSON.stringify(sparseIssues));

  const groundedButNoStrut = cloneRobotFixture(ARM_4DOF_GRIPPER);
  groundedButNoStrut.links[1].parts = [{ kind: "disc", radius: 0.052 }];
  const missingStrut = generatedRobotVisualIssues(groundedButNoStrut);
  assert.ok(missingStrut.some((issue) => /Joint "shoulder".*not supported by parent link "turret"/.test(issue)), JSON.stringify(missingStrut));
  assert.equal(missingStrut.some((issue) => /"waist"/.test(issue)), false, "grounded layered base + platter still support the waist joint");

  // The reference archetypes are fully assembled and pass every check.
  for (const fixture of [PAN_TILT_2DOF, ARM_3DOF, ARM_4DOF_GRIPPER]) {
    assert.deepEqual(generatedRobotVisualIssues(fixture), [], fixture.name);
  }
});

test("robot arms include a gripper by default unless the prompt asks otherwise", () => {
  const armPrompt = "Create a new 3-DOF robot arm with 3 servos, with one potentiometer controlling each servo.";
  const panTiltPrompt = "Create a new 2-DOF pan-tilt camera mount with two servos controlled by a potentiometer.";
  const noGripperPrompt = "Create a new 3-DOF robot arm without a gripper.";
  const alternateToolPrompt = "Create a robot arm with a pen holder instead of a gripper.";
  const penHolderPrompt = "Create a robot arm with a pen holder at the end.";

  assert.equal(gripperExpectationForPrompt(armPrompt), "require");
  assert.equal(gripperExpectationForPrompt(panTiltPrompt), "any");
  assert.equal(gripperExpectationForPrompt(noGripperPrompt), "forbid");
  assert.equal(gripperExpectationForPrompt(alternateToolPrompt), "forbid");
  assert.equal(gripperExpectationForPrompt(penHolderPrompt), "any");
  assert.equal(gripperExpectationForPrompt(undefined), "any");

  // A bare 3-DOF arm (no gripper part) is rejected for an arm prompt and triggers the repair hint.
  const bareArm = cloneRobotFixture(ARM_3DOF);
  bareArm.links[3].parts = [{ kind: "link", length: 0.115, width: 0.032, material: "aluminum", origin: [0, 0, 0] }];
  const bareIssues = generatedRobotEndEffectorIssues(bareArm, armPrompt);
  assert.ok(bareIssues.some((issue) => /default gripper end effector/.test(issue)), JSON.stringify(bareIssues));
  assert.ok(bareIssues.some((issue) => /fixed gripper part on the last arm link/.test(issue)));
  assert.ok(generatedRobotVisualIssues(bareArm, armPrompt).some((issue) => /default gripper end effector/.test(issue)));
  assert.deepEqual(generatedRobotVisualIssues(bareArm), [], "no prompt keeps legacy fixture-only checks unchanged");

  // The 3-DOF fixture now includes a fixed gripper on the forearm and satisfies the default rule.
  const fixedGripper = ARM_3DOF.links.find((link) => link.id === "forearm")?.parts?.find((part) => part.kind === "gripper");
  assert.ok(fixedGripper && fixedGripper.kind === "gripper");
  assert.deepEqual(fixedGripper.origin, [0, 0, 0.115]);
  assert.deepEqual(generatedRobotEndEffectorIssues(ARM_3DOF, armPrompt), []);
  assert.deepEqual(generatedRobotEndEffectorIssues(ARM_4DOF_GRIPPER, armPrompt), []);

  // Pan-tilt mounts and explicit no-gripper/alternate-tool prompts are exempt.
  assert.deepEqual(generatedRobotEndEffectorIssues(PAN_TILT_2DOF, panTiltPrompt), []);
  assert.deepEqual(generatedRobotEndEffectorIssues(bareArm, noGripperPrompt), []);
  const forbiddenIssues = generatedRobotEndEffectorIssues(ARM_4DOF_GRIPPER, noGripperPrompt);
  assert.ok(forbiddenIssues.some((issue) => /asked for no gripper/.test(issue)), JSON.stringify(forbiddenIssues));
});

test("generateRoboticsProject accumulates usage across repair attempts", async () => {
  const project = panTiltProject(PAN_TILT_CODE);
  const bad = cloneRobotFixture(PAN_TILT_2DOF);
  bad.joints[0].actuator!.componentId = "nope";
  let attempt = 0;
  const usage: Array<[number, number]> = [];
  const result = await generateRoboticsProject({
    prompt: "robot arm",
    project,
    model: "m",
    apiKey: "k",
    fetchImpl: (async () => {
      attempt += 1;
      return jsonResponse(geminiPayload(attempt === 1 ? bad : PAN_TILT_2DOF, { promptTokenCount: 10 * attempt, candidatesTokenCount: 5 * attempt }));
    }) as typeof fetch,
    onProviderUsage: (i, o) => usage.push([i, o]),
  });
  assert.equal(result.ok, true);
  assert.deepEqual(usage, [[10, 5], [20, 10]]);
});
