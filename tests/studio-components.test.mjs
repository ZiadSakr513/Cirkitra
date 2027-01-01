import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const studioUrl = new URL("../app/studio.tsx", import.meta.url);
const symbolsUrl = new URL("../app/schematic-symbols.tsx", import.meta.url);
const symbolStylesUrl = new URL("../app/schematic-symbols.css", import.meta.url);
const globalStylesUrl = new URL("../app/globals.css", import.meta.url);

test("component category filters expose horizontal scrolling when the row overflows", async () => {
  const [studio, styles] = await Promise.all([
    readFile(studioUrl, "utf8"),
    readFile(globalStylesUrl, "utf8"),
  ]);
  const categoryRule = styles.match(/\.category-list \{([^}]+)\}/)?.[1];

  assert.ok(categoryRule, "category list styles should be present");
  assert.match(categoryRule, /min-width: 0/);
  assert.match(categoryRule, /overflow-x: auto/);
  assert.match(categoryRule, /scrollbar-width: thin/);
  assert.match(styles, /\.category-list::-webkit-scrollbar \{\s*height: 7px/);
  assert.match(styles, /\.category-list::-webkit-scrollbar-thumb \{/);
  assert.match(studio, /className="category-list" role="group"[^>]*tabIndex=\{0\}/);
});

test("schematic symbols omit wiring fault badges while simulation errors remain available", async () => {
  const [studio, symbols] = await Promise.all([
    readFile(studioUrl, "utf8"),
    readFile(symbolsUrl, "utf8"),
  ]);

  assert.doesNotMatch(studio, /Ready to simulate/);
  assert.doesNotMatch(studio, /CAPABILITY_LABELS/);
  assert.doesNotMatch(studio, /capability--\$\{simulationCapability\(part\)\}/);
  assert.doesNotMatch(symbols, /Ready to simulate/);
  assert.doesNotMatch(symbols, /status !== "idle" && !state\.fault/);
  assert.doesNotMatch(symbols, /state\.fault \? "Wiring fault"/);
});

test("generation failures show a concrete next step with diagnostics and safe retry", async () => {
  const studio = await readFile(studioUrl, "utf8");
  assert.match(studio, /generationFailureNextStep\(failedGeneration\?\.code, generationErrorDetails\)/);
  assert.match(studio, /className="generation-error-next-action"/);
  assert.match(studio, /Your current circuit was not changed\./);
});

test("registry symbol names wrap across words instead of into vertical letters", async () => {
  const styles = await readFile(symbolStylesUrl, "utf8");
  const nameRule = styles.match(/\.symbol-registry__body b \{([^}]+)\}/)?.[1];
  const manufacturerRule = styles.match(/\.symbol-registry__body small \{([^}]+)\}/)?.[1];

  assert.ok(nameRule, "symbol name rule should be present");
  assert.ok(manufacturerRule, "manufacturer rule should be present");
  assert.match(styles, /\.symbol-registry__body \{[^}]*padding: 4px 42px/);
  for (const rule of [nameRule, manufacturerRule]) {
    assert.match(rule, /max-width: 100%/);
    assert.match(rule, /overflow-wrap: break-word/);
    assert.match(rule, /word-break: normal/);
    assert.doesNotMatch(rule, /anywhere|break-all/);
  }
});

test("Arduino Uno pin names and terminals stay readable beside its board artwork", async () => {
  const styles = await readFile(symbolStylesUrl, "utf8");
  const labelRule = styles.match(/\.component-arduino-uno \.schematic-pin \{([^}]+)\}/)?.[1];

  assert.ok(labelRule, "Uno pin label rule should be present");
  assert.match(labelRule, /font-size: 10px/);
  assert.match(labelRule, /font-weight: 600/);
  assert.match(labelRule, /text-shadow:/);
  assert.match(styles, /\.component-arduino-uno \.schematic-pin i \{[^}]*width: 9px; height: 9px/);
  assert.match(styles, /\.component-arduino-uno \.schematic-pin\.connected i \{\s*width: 11px;\s*height: 11px/);
});

test("all registered boards render readable pin names over their board artwork", async () => {
  const [studio, styles] = await Promise.all([
    readFile(studioUrl, "utf8"),
    readFile(symbolStylesUrl, "utf8"),
  ]);

  assert.match(studio, /const showLabels = !definition\?\.symbol \|\| isBoard \|\| hasArtwork/);
  for (const boardType of [
    "arduino-mega-2560",
    "arduino-nano-classic",
    "esp32-devkitc-v4",
    "esp8266-nodemcu-v1",
    "raspberry-pi-pico",
  ]) {
    assert.match(styles, new RegExp(`\\.component-${boardType} \\.schematic-pin`));
  }
  assert.match(styles, /\.symbol-registry__pin \{[^}]*z-index: 6/);
});

test("Arduino Uno is visible in the component library", async () => {
  const source = (await readFile(studioUrl, "utf8")).replace(/\r\n/g, "\n");
  const partsFactory = source.match(
    /const parts = useMemo\([\s\S]*?\}, \[paletteCategory, paletteSearch\]\);/,
  )?.[0];

  assert.ok(partsFactory, "component library factory should be present");
  assert.match(partsFactory, /SUPPORTED_COMPONENT_TYPES\s*\n?\s*\.map/);
  assert.doesNotMatch(partsFactory, /arduino-uno/);
  assert.match(source, /boards: "Boards"/);
  assert.doesNotMatch(source, /SUPPORTED_COMPONENT_TYPES\.length\s*-\s*1/);
});

test("Arduino Uno uses the ordinary component removal path", async () => {
  const source = (await readFile(studioUrl, "utf8")).replace(/\r\n/g, "\n");

  assert.match(source, /removeComponentFromProject\(current, componentId\)/);
  assert.match(source, /removeComponent\(selected\.(?:id)|selectedId\)/);
  assert.match(source, /removeComponent\(selected\.id\)/);
  assert.doesNotMatch(source, /selected\.type\s*!==\s*"arduino-uno"/);
  assert.doesNotMatch(
    source,
    /component\.id\s*!==\s*selectedId\s*\|\|\s*component\.type\s*===\s*"arduino-uno"/,
  );
});

test("fresh AI builds are centered and fitted while edits keep the existing canvas layout", async () => {
  const source = (await readFile(studioUrl, "utf8")).replace(/\r\n/g, "\n");
  const submitPrompt = source.match(
    /const submitPrompt = async[\s\S]*?\n  };\n\n  const exportProject/,
  )?.[0];

  assert.ok(submitPrompt, "submitPrompt implementation should be present");
  assert.match(submitPrompt, /const isEdit = result\.generationMode === "edit"/);
  assert.match(
    submitPrompt,
    /components: spaceGeneratedComponents\(parsed\.data\.components/,
  );
  assert.match(submitPrompt, /fixedComponentIds/);
  assert.match(submitPrompt, /if \(!isEdit \|\| layoutChanged\) fitComponentsInCanvas\(nextProject\.components\)/);
  assert.match(submitPrompt, /if \(isEdit\) \{[\s\S]*setSelectedIds\(addedIds\.length \? addedIds/);
  assert.match(submitPrompt, /setPendingPin\(null\)/);
});

test("sketch editor wraps long lines and provides vertical scrolling", async () => {
  const [studio, styles, route] = await Promise.all([
    readFile(studioUrl, "utf8"),
    readFile(globalStylesUrl, "utf8"),
    readFile(new URL("../app/api/ai/generate/implementation.ts", import.meta.url), "utf8"),
  ]);

  assert.match(studio, /ref={codeLineNumbersRef}/);
  assert.match(studio, /onScroll=\{\(event\) => \{ if \(codeLineNumbersRef\.current\)/);
  assert.match(styles, /\.code-editor pre \{[^}]*overflow-y: hidden/);
  assert.match(styles, /\.code-editor textarea \{[^}]*overflow-x: hidden; overflow-y: auto;[^}]*white-space: pre-wrap; overflow-wrap: anywhere/);
  assert.match(route, /Format every sketch as readable multiline C\+\+ with two-space indentation/);
});

test("imported projects fit their components into the visible canvas", async () => {
  const source = (await readFile(studioUrl, "utf8")).replace(/\r\n/g, "\n");
  const importProject = source.match(
    /const importProject = async[\s\S]*?\n  };\n\n  return \(/,
  )?.[0];

  assert.ok(importProject, "importProject implementation should be present");
  assert.match(importProject, /const imported = \{ \.\.\.parsed\.data, id: projectRef\.current\.id \}/);
  assert.match(importProject, /commitProject\(imported\)/);
  assert.match(importProject, /fitComponentsInCanvas\(imported\.components\)/);
});

test("Gemini generation defaults to supported Flash-Lite and is sent with prompts", async () => {
  const source = (await readFile(studioUrl, "utf8")).replace(/\r\n/g, "\n");

  assert.match(source, /const DEFAULT_GEMINI_MODEL[^=]*=\s*"gemini-3\.5-flash-lite"/);
  assert.match(source, /const GEMINI_MODELS = \["gemini-3\.5-flash-lite"\] as const/);
  assert.doesNotMatch(source, /"gemini-3\.5-flash"\s*:/);
  assert.match(source, /"gemini-3\.5-flash-lite"/);
  assert.match(source, /localStorage\.getItem\(MODEL_STORAGE_KEY\)/);
  assert.match(source, /localStorage\.setItem\(MODEL_STORAGE_KEY, nextModel\)/);
  assert.match(source, /assistantMode: requestMode/);
  assert.match(source, /generationModeOverride/);
  assert.match(source, /chatHistory: requestHistory/);
  assert.match(source, /useState<AssistantMode>\("build"\)/);
  assert.match(source, /className="assistant-mode-select"/);
  assert.match(source, /aria-label="Assistant mode"/);
  assert.match(source, /<option value="chat">Chat<\/option>/);
  assert.match(source, /<option value="build">Build<\/option>/);
  assert.match(source, /aria-label="AI model"/);
  assert.doesNotMatch(source, /generationTarget|Design only/);
  assert.match(source, /AI CIRCUIT BUILDER/);
  assert.match(source, /GENERAL AI CHAT/);
  assert.match(source, /Chat doesn’t use circuit requests\./);
  assert.match(source, /"gemini-3\.5-flash-lite": "Autopilot"/);
  assert.doesNotMatch(source, />\s*GEMINI CIRCUIT PLANNER/);
  assert.doesNotMatch(source, /sent to Gemini|Gemini generation failed/);
  assert.doesNotMatch(source, /AI-generated circuits only/);
});

test("assistant chat area can be resized independently from its fixed prompt composer", async () => {
  const [source, styles] = await Promise.all([
    readFile(studioUrl, "utf8"),
    readFile(globalStylesUrl, "utf8"),
  ]);

  assert.match(source, /assistantPrompt: number/);
  assert.match(source, /aria-label="Resize chat and prompt panels"/);
  assert.match(source, /className=\{`panel-resizer panel-resizer-assistant/);
  assert.match(source, /onPointerDown=\{\(event\) => beginPanelResize\("assistantPrompt", event\)\}/);
  assert.match(source, /panelSizes\.assistantPrompt \+ step/);
  assert.match(source, /"--assistant-prompt-height": `\$\{panelSizes\.assistantPrompt\}px`/);
  assert.match(styles, /grid-template-rows: 43px minmax\(0, 1fr\) 11px var\(--assistant-prompt-height, 320px\)/);
  assert.match(styles, /\.prompt-controls-scroll \{[^}]*overflow-y: auto/);
  assert.match(styles, /\.panel-resizer-assistant \{[^}]*cursor: row-resize/);
});

test("AI generation streams progress and keeps failed prompts available for retry", async () => {
  const source = (await readFile(studioUrl, "utf8")).replace(/\r\n/g, "\n");
  const submitPrompt = source.match(
    /const submitPrompt = async[\s\S]*?\n  };\n\n  const exportProject/,
  )?.[0];

  assert.ok(submitPrompt, "submitPrompt implementation should be present");
  assert.match(submitPrompt, /Accept: "application\/x-ndjson"/);
  assert.match(submitPrompt, /readGenerationResponse\(response, setGenerationStage\)/);
  assert.match(submitPrompt, /result\.kind === "mode-clarification"/);
  assert.match(submitPrompt, /modeChoice: \{ prompt: clean, model: responseModel \}/);
  assert.match(submitPrompt, /setFailedGeneration\(\{ prompt: clean, model: retryModel, assistantMode: requestMode/);
  assert.match(source, />Edit current circuit<\/button>/);
  assert.match(source, />Create new circuit<\/button>/);
  assert.match(source, /submitPrompt\(modeChoice\.prompt, true, modeChoice\.model, "build", \[\], "edit"\)/);
  assert.match(source, /submitPrompt\(modeChoice\.prompt, true, modeChoice\.model, "build", \[\], "create"\)/);
  assert.match(source, /submitPrompt\(failedGeneration\.prompt, true, failedGeneration\.model, failedGeneration\.assistantMode, failedGeneration\.chatHistory, failedGeneration\.generationModeOverride\)/);
  assert.match(source, /Your current circuit was not changed\./);
});

test("canvas marquee selects and deletes multiple components", async () => {
  const source = (await readFile(studioUrl, "utf8")).replace(/\r\n/g, "\n");

  assert.match(source, /type MarqueeState/);
  assert.match(source, /className="selection-marquee"/);
  assert.match(source, /setSelectedIds\(nextSelectedIds\)/);
  assert.match(source, /removeSelectedComponents/);
  assert.match(source, /removeComponentsFromProject\(current, existingIds\)/);
  assert.match(source, /Delete removes all/);
});

test("select all and bulk delete work even when a canvas button has focus", async () => {
  const source = (await readFile(studioUrl, "utf8")).replace(/\r\n/g, "\n");

  assert.match(source, /const selectAllComponents = useCallback/);
  assert.match(source, /projectRef\.current\.components\.map\(\(component\) => component\.id\)/);
  assert.match(source, /event\.key\.toLowerCase\(\) === "a"/);
  assert.match(source, /if \(!editing && \(event\.key === "Delete" \|\| event\.key === "Backspace"\)/);
  assert.doesNotMatch(source, /if \(!interactive && \(event\.key === "Delete" \|\| event\.key === "Backspace"\)/);
});

test("deterministic generation failures point to diagnostics instead of repeating the same retry", async () => {
  const source = (await readFile(studioUrl, "utf8")).replace(/\r\n/g, "\n");
  const messageHelper = source.match(/function conciseGenerationError\(error: GenerationRequestError\) \{[\s\S]*?\n\}/)?.[0];

  assert.ok(messageHelper, "generation failure guidance should be centralized");
  assert.match(messageHelper, /Open View diagnostics/);
  assert.match(messageHelper, /simplify the request/);
  assert.doesNotMatch(messageHelper, /Retry this prompt/);
  assert.match(source, /failedGeneration\?\.retryable && <button/);
});

test("pan mode still allows components to be dragged", async () => {
  const source = (await readFile(studioUrl, "utf8")).replace(/\r\n/g, "\n");
  const beginDrag = source.match(
    /const beginDrag = \(event: ReactPointerEvent, component: CircuitComponent\) => \{[\s\S]*?\n  \};/,
  )?.[0];

  assert.ok(beginDrag, "component drag handler should be present");
  assert.doesNotMatch(beginDrag, /canvasTool\s*===\s*"pan"/);
  assert.match(beginDrag, /setDragState/);
  assert.match(source, /Drag empty canvas to pan, or drag a component to move it/);
});

test("mobile users can open both workspace side panels", async () => {
  const [source, styles] = await Promise.all([
    readFile(studioUrl, "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);

  assert.match(source, /type MobilePanel = "library" \| "assistant" \| null/);
  assert.match(source, /setMobilePanel\("library"\)/);
  assert.match(source, /setMobilePanel\("assistant"\)/);
  assert.match(source, /aria-controls="components-panel"/);
  assert.match(source, /aria-controls="ai-panel"/);
  assert.match(styles, /\.parts-panel\.mobile-open \{ display: flex/);
  assert.match(styles, /\.ai-panel\.mobile-open \{ display: grid/);
  assert.match(styles, /\.mobile-panel-backdrop/);
  assert.match(styles, /\.canvas-column \{ grid-template-rows: 72px minmax\(0, 1fr\); \}/);
  assert.doesNotMatch(styles, /\.zoom-controls button:first-child[\s\S]*?display: none/);
  assert.doesNotMatch(styles, /\.zoom-controls button:nth-child\(3\)[\s\S]*?display: none/);
});

test("3D Robot tab is a lazy workspace view behind a Schematic/3D Robot switch", async () => {
  const [
    studio,
    viewport,
    partsThree,
    styles,
    robotLabPage,
    studioLabPage,
    fixturePreview,
  ] = await Promise.all([
    readFile(studioUrl, "utf8"),
    readFile(new URL("../app/robot-viewport.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/robot-parts-three.ts", import.meta.url), "utf8"),
    readFile(globalStylesUrl, "utf8"),
    readFile(new URL("../app/lab/robot/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/lab/studio/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/lab/robot/robot-fixture-preview.tsx", import.meta.url), "utf8"),
  ]);

  // Studio integration: lazy viewport, view switch, dev fixture flag, model edits persist.
  assert.match(studio, /dynamic\(\(\) => import\("\.\/robot-viewport"\)/);
  assert.match(studio, /NEXT_PUBLIC_ROBOTICS_DEV_PREVIEW/);
  assert.match(studio, /DEV_ROBOT_FIXTURE/);
  assert.match(studio, /className="view-switch" role="tablist" aria-label="Workspace view"/);
  assert.match(studio, /3D Robot/);
  assert.match(studio, /<RobotViewport[\s\S]*?model=\{robotModel\}[\s\S]*?onViewportStatus=\{setRobotViewportStatus\}[\s\S]*?onModelCommit=\{commitRobotModel\}/);
  assert.match(studio, /safeParseRoboticsProject\(project\.robotics\)/);
  assert.doesNotMatch(studio, /useRobotPose|solveRobotPose|resolveJointCommands/);

  // Viewport: world poses come from the physics worker; no direct MuJoCo import or custom FK.
  assert.match(viewport, /new Worker\(new URL\("\.\/robot-physics\.worker\.ts", import\.meta\.url\)/);
  assert.match(viewport, /group\.position\.set\(buffer\[offset\], buffer\[offset \+ 1\], buffer\[offset \+ 2\]\)/);
  assert.match(viewport, /group\.quaternion\.set\(buffer\[offset \+ 4\], buffer\[offset \+ 5\], buffer\[offset \+ 6\], buffer\[offset \+ 3\]\)/);
  assert.doesNotMatch(viewport, /from\s+["']@mujoco\/mujoco/);
  assert.doesNotMatch(viewport, /setFromAxisAngle|solveRobotPose|useRobotPose|resolveJointCommands/);
  assert.match(viewport, /createJointHardwareGroup\(joint\.axis, vertical \? "slewing" : "clevis"\)/);
  assert.match(viewport, /createPartGroup/);
  assert.match(viewport, /getLinkWorldPoses/);
  assert.match(viewport, /disposeRobotPartCaches\(\)/);

  // Procedural mechanical part geometry and reusable materials/caches.
  assert.match(partsThree, /RoundedBoxGeometry/);
  assert.match(partsThree, /ExtrudeGeometry/);
  assert.match(partsThree, /createPartGroup/);
  assert.match(partsThree, /createJointHardwareGroup/);
  assert.match(partsThree, /disposeRobotPartCaches/);

  // Overlay + responsive layout guards.
  assert.match(styles, /\.view-switch \{/);
  assert.match(styles, /\.robot-bottom-overlay \{[^}]*display: flex/);
  assert.match(styles, /\.robot-joint-panel \{[^}]*position: relative/);
  assert.match(styles, /@container schematic \(max-width: 620px\) \{[^}]*\.robot-hint \{ display: none; \}/);

  // Dev-only lab routes must 404 in production; fixture gallery covers all three fixtures.
  assert.match(robotLabPage, /process\.env\.NODE_ENV === "production"\) notFound\(\)/);
  assert.match(studioLabPage, /process\.env\.NODE_ENV === "production"\) notFound\(\)/);
  assert.match(fixturePreview, /Pan-tilt 2-DOF/);
  assert.match(fixturePreview, /ARM_3DOF/);
  assert.match(fixturePreview, /ARM_4DOF_GRIPPER/);
  assert.match(fixturePreview, /CARTESIAN_3DOF/);
  assert.match(fixturePreview, /SCARA_4DOF/);
  assert.match(fixturePreview, /TWIN_ARM_TURRET/);
  assert.match(fixturePreview, /ROVER_2WD/);
  assert.match(fixturePreview, /ROVER_4WD/);
  assert.match(fixturePreview, /GRIPPER_GRASP_TEST/);
  assert.match(fixturePreview, /MOBILE_MANIPULATOR/);
  assert.match(fixturePreview, /playGraspDemo/);
  assert.match(fixturePreview, /PARALLELOGRAM_ARM_4DOF/);
  assert.match(fixturePreview, /QUADRUPED_8DOF/);
  assert.match(fixturePreview, /playParallelogramDemo/);
  assert.match(fixturePreview, /playQuadrupedDemo/);
  assert.match(fixturePreview, /IMPORTED_MESH_BRACKET/);
});

test("live robot physics runs MuJoCo in a worker with typed-array telemetry and clean lifecycle", async () => {
  const [worker, protocol, simulation, controller, viewport, styles, packageJson] = await Promise.all([
    readFile(new URL("../app/robot-physics.worker.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/robot-physics-protocol.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/simulation.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/servo-controller.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/robot-viewport.tsx", import.meta.url), "utf8"),
    readFile(globalStylesUrl, "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);

  // Worker owns the official MuJoCo runtime and steps at the compiled fixed timestep.
  assert.match(worker, /import loadMujoco from "@mujoco\/mujoco"/);
  assert.match(worker, /new RobotPhysicsSession\(runtime, message\.robot/);
  assert.match(worker, /const TICK_INTERVAL_MS = 4;/);
  assert.match(worker, /session\.metadata\.timeStepSeconds/);
  assert.match(worker, /post\(message, \[bodyPoseBuffer\.buffer, jointStateBuffer\.buffer, propPoseBuffer\.buffer, gripperStateBuffer\.buffer\]\)/);
  for (const messageType of ["init", "setTargets", "setRunning", "setServoPower", "reset", "shutdown"]) {
    assert.match(worker, new RegExp(`type === "${messageType}"|case "${messageType}"`));
  }
  assert.match(worker, /message\.type === "shutdown"[\s\S]*?disposeSession\(\)/);
  assert.match(protocol, /Float64Array/);
  assert.match(protocol, /RobotCompilationMetadata/);

  // Simulation wrapper compiles via the real MJCF compiler and applies the pure servo controller.
  assert.match(simulation, /compileRobotToMjcf\(robot\)/);
  assert.match(simulation, /servoControlTorque\(/);
  assert.match(simulation, /mj_step\(this\.model, this\.data\)/);
  assert.match(simulation, /mj_resetDataKeyframe/);
  assert.match(simulation, /mj_resetData\(/);
  assert.match(controller, /if \(input\.enabled === false\) return 0;/);
  assert.match(controller, /clampNumber\(raw, -limit, limit\)/);

  // Viewport: explicit lifecycle, controls, live joint readouts and robot inspector.
  assert.match(viewport, /document\.addEventListener\("visibilitychange"/);
  assert.match(viewport, /const desiredRunning = lifecycleRef\.current[\s\S]*?type: "setRunning", running: desiredRunning/);
  assert.match(viewport, /type: "setRunning", running: false/);
  assert.match(viewport, /worker\.onmessage = null/);
  assert.match(viewport, /worker\.terminate\(\)/);
  assert.match(viewport, /type: "shutdown"/);
  assert.match(viewport, /\{effectiveRunning \? "Pause" : "Play"\}/);
  assert.match(viewport, /Reset pose/);
  assert.match(viewport, /aria-label=\{`\$\{joint\.name\} target \$\{isLinear \? "position" : "angle"\}`\}/);
  assert.match(viewport, /Robot inspector/);
  assert.match(viewport, /data-physics-running=/);
  assert.match(viewport, /data-sim-time=/);
  assert.match(viewport, /data-steps-per-second=/);
  assert.match(viewport, /TELEMETRY_INTERVAL_MS = 100/);

  // Physics panel CSS: scrolls vertically only, never horizontally.
  const panelRule = styles.match(/\.robot-physics-panel \{([^}]+)\}/)?.[1];
  assert.ok(panelRule, "physics panel rule should be present");
  assert.match(panelRule, /overflow-x: hidden/);
  assert.match(panelRule, /overflow-y: auto/);

  // New headless tests must be part of the full test script.
  const testScript = JSON.parse(packageJson).scripts.test;
  assert.match(testScript, /lib\/robotics\/servo-controller\.test\.ts/);
  assert.match(testScript, /lib\/robotics\/simulation\.test\.ts/);
});

test("Phase 5 couples the circuit simulator, shared lifecycle, and robot drives in Studio", async () => {
  const [
    studio,
    viewport,
    potInputs,
    protocol,
    worker,
    simulation,
    bindings,
    demoProject,
    viewerCss,
    schematicCss,
    labStudioPage,
    packageJson,
  ] = await Promise.all([
    readFile(studioUrl, "utf8"),
    readFile(new URL("../app/robot-viewport.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/robot-pot-inputs.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/robot-physics-protocol.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/robot-physics.worker.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/simulation.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/bindings.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/demo-project.ts", import.meta.url), "utf8"),
    readFile(globalStylesUrl, "utf8"),
    readFile(symbolStylesUrl, "utf8"),
    readFile(new URL("../app/lab/studio/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);

  // Studio wires the circuit-driven lifecycle, bindings, and pot overlays into the viewport.
  assert.match(studio, /resolveRobotJointDrives\(robotModel, circuitProject, snapshot\)/);
  assert.match(studio, /<RobotViewport[\s\S]*?lifecycle=\{robotLifecycle\}[\s\S]*?drives=\{robotDrives\}[\s\S]*?bindings=\{robotBindings\?\.joints\}[\s\S]*?electrical=\{robotElectrical\}[\s\S]*?onTelemetry=\{handleRobotTelemetry\}[\s\S]*?sensorComponents=\{robotSensorComponents\}[\s\S]*?potentiometers=\{robotPotentiometers\}[\s\S]*?potHandlers=\{robotPotHandlers\}/);
  assert.match(studio, /running: snapshot\.status === "running" && buildState !== "error"/);
  assert.match(studio, /const resetSimulation = \(\) => \{[\s\S]*?simulator\.reset\(\);[\s\S]*?setRobotResetToken\(\(value\) => value \+ 1\)/);
  assert.match(studio, /onClick=\{resetSimulation\} title="Reset circuit and robot"/);
  assert.match(studio, /const runOrPause = async[\s\S]*?simulator\.pause\(\);[\s\S]*?await build\(true\)[\s\S]*?simulator\.run\(\)/);
  assert.match(studio, /restoreProjectSnapshot\(historyRef\.current\[index\], projectRef\.current\)/);
  assert.match(studio, /Live 3D physics/);
  assert.doesNotMatch(studio, /Static mechanical preview/);
  assert.match(labStudioPage, /createRoboticsArmDemoProject\(\)/);
  assert.match(demoProject, /robotics: structuredClone\(ARM_3DOF\)/);
  assert.match(demoProject, /id: "servo_waist"/);
  assert.match(demoProject, /id: "pot_waist"/);

  // Pot fast path: pure helpers, silent simulator update, refs-only drag, single commit/cancel.
  assert.match(studio, /potGestureRef = useRef<PotGesture \| null>\(null\)/);
  assert.match(studio, /potOverridesRef = useRef<Record<string, number>>\(\{\}\)/);
  assert.match(studio, /simulator\.updateProjectLive\(applyPotOverrides\(gesture\.baseProject, potOverridesRef\.current\)\)/);
  const updatePotDrag = studio.match(/const updatePotDrag = \(componentId: string, requestedValue: number\) => \{[\s\S]*?\n  \};/)?.[0];
  assert.ok(updatePotDrag, "updatePotDrag implementation should be present");
  assert.match(updatePotDrag, /potOverridesRef\.current = \{ \[componentId\]: next \}/);
  assert.match(updatePotDrag, /simulator\.updateProjectLive\(applyPotOverrides/);
  assert.match(updatePotDrag, /ensurePotSimulationRunning\(\)/);
  assert.doesNotMatch(updatePotDrag, /setProject|commitProject|setSnapshot|setSelectedIds|routeWorkerRef/);
  const commitPotDrag = studio.match(/const commitPotDrag = \(componentId: string\) => \{[\s\S]*?\n  \};/)?.[0];
  assert.ok(commitPotDrag, "commitPotDrag implementation should be present");
  assert.match(commitPotDrag, /commitProject\(nextProject\)/);
  assert.equal((commitPotDrag.match(/commitProject\(/g) ?? []).length, 1, "one Undo commit per gesture");
  const cancelPotDrag = studio.match(/const cancelPotDrag = \(componentId: string\) => \{[\s\S]*?\n  \};/)?.[0];
  assert.ok(cancelPotDrag, "cancelPotDrag implementation should be present");
  assert.doesNotMatch(cancelPotDrag, /commitProject|setProject/);
  assert.match(cancelPotDrag, /simulator\.updateProjectLive\(gesture\.baseProject\)/);
  assert.match(studio, /nativePotWheelHandlerRef/);
  assert.match(studio, /addEventListener\("wheel", onWheel, \{ passive: false \}\)/);
  assert.match(studio, /if \(signature === lastWireRouteSignatureRef\.current\) return;/);
  // Schematic pot dial control: DOM-direct dial/badge updates + keyboard/wheel/pointer wiring.
  assert.match(studio, /className="pot-dial-control"[\s\S]*?role="slider"[\s\S]*?data-pot-control=\{component\.id\}/);
  assert.match(studio, /const symbol = article\.querySelector<HTMLElement>\("\.schematic-symbol--potentiometer"\)/);
  assert.match(studio, /symbol\.style\.setProperty\("--symbol-pot-value", `\$\{clamped\}%`\)/);
  assert.match(studio, /badge\.setAttribute\("data-value", `\$\{clamped\}%`\)/);
  assert.match(studio, /potOverridesRef/);
  assert.match(studio, /useLayoutEffect\(\(\) => \{[\s\S]*?applyPotDomValue\(componentId, overrides\[componentId\]\)/);
  assert.match(studio, /potPointerAngleDeg\(event\.clientX, event\.clientY, centerX, centerY\)/);
  assert.match(studio, /potAngleDeltaDeg\(drag\.lastAngle, angle\)/);
  assert.match(studio, /onDoubleClick=\{\(event\) => handlers\.potDoubleClick\(event, component\.id\)\}/);
  assert.match(schematicCss, /\.pot-dial-control \{/);
  assert.match(schematicCss, /\.pot-live-badge::after \{ content: attr\(data-value\); \}/);

  // 3D Inputs overlay: native range per pot, auto-start via callbacks, Escape/wheel/dblclick, persisted collapse.
  assert.match(potInputs, /ROBOT_POT_INPUTS_STORAGE_KEY = "cirkitra.robot-pot-inputs-collapsed\.v1"/);
  assert.match(potInputs, /type="range"[\s\S]*?min=\{POT_MIN\}[\s\S]*?max=\{POT_MAX\}[\s\S]*?defaultValue=\{pot\.value\}/);
  assert.match(potInputs, /aria-label=\{`\$\{pot\.label\} potentiometer`\}/);
  assert.match(potInputs, /input\.addEventListener\("wheel", handleWheel, \{ passive: false \}\)/);
  assert.match(potInputs, /if \(event\.key === "Escape"\)/);
  assert.match(potInputs, /clearWheelTimer\(gesture\)/);
  assert.match(potInputs, /applyDisplayValue\(POT_DEFAULT\)/);
  assert.match(potInputs, /badgeRef\.current\.setAttribute\("data-value"/);
  assert.match(viewerCss, /\.robot-pot-value::after \{ content: attr\(data-value\); \}/);
  assert.match(viewerCss, /\.robot-inputs-panel \{/);
  assert.match(viewerCss, /\.robot-drive-row \{/);

  // Viewport circuit mode: shared lifecycle sync, drive sync, playback speed, input overlay, mutual collapse.
  assert.match(viewport, /export interface RobotViewportLifecycle/);
  assert.match(viewport, /lifecycle\?: RobotViewportLifecycle/);
  assert.match(viewport, /drives\?: Record<string, RobotViewportDrive>/);
  assert.match(viewport, /bindings\?: Record<string, RobotJointBinding>/);
  assert.match(viewport, /data-robot-control-mode=\{controlled \? "circuit" : "manual"\}/);
  assert.match(viewport, /type: "setJointDrives", drives/);
  assert.match(viewport, /type: "setPlaybackSpeed", speed: lifecycle\.playbackSpeed/);
  assert.match(viewport, /sync\.resetToken !== lifecycle\.resetToken/);
  assert.match(viewport, /RobotPotInputs/);
  assert.match(viewport, /if \(!next\) \{\s*setInputsCollapsed\(true\)/);
  assert.match(viewport, /if \(!next\) \{\s*setJointsCollapsed\(true\)/);
  assert.match(viewport, /data-drive-joint=\{joint\.id\}/);
  assert.match(viewport, /data-binding-status=\{bindingStatus\}/);
  assert.match(viewport, /data-binding-status=\{bindingStatus \?\? ""\}/);
  assert.match(viewport, /message\.forceUpdate === true/);

  // Protocol + worker + session: per-joint drives, playback speed, force-update state.
  assert.match(protocol, /type: "setJointDrives"/);
  assert.match(protocol, /type: "setPlaybackSpeed"/);
  assert.match(protocol, /forceUpdate\?: boolean/);
  assert.match(worker, /session\.setJointDrives\(message\.drives\)/);
  assert.match(worker, /elapsedSeconds = [^\n]*\* playbackSpeed/);
  assert.match(worker, /playbackSpeed = validPlaybackSpeed\(message\.speed\)/);
  assert.match(worker, /publishState\(undefined, true\)/);
  assert.match(simulation, /setJointDrives\(drives: Record<string, RobotJointDriveInput>\)/);
  assert.match(simulation, /enabled: this\.isJointEnabled\(joint\.jointId\)/);
  assert.match(simulation, /joint\.actuator && this\.isJointEnabled\(joint\.jointId\) \? 1 : 0/);
  assert.match(bindings, /status: "unwired"/);
  assert.match(bindings, /status: "not-attached"/);
  assert.match(bindings, /resolveServoPowered\(project, snapshot, component\) \? "active" : "unpowered"/);
  assert.match(bindings, /status: "unbound"/);
  assert.match(bindings, /actuator\.offsetDeg \+ actuator\.direction \* (?:signal\.)?servoAngleDeg/);

  const testScript = JSON.parse(packageJson).scripts.test;
  assert.match(testScript, /lib\/circuit\/potentiometer\.test\.ts/);
  assert.match(testScript, /lib\/robotics\/bindings\.test\.ts/);
  assert.match(testScript, /lib\/simulator\/live-project\.test\.ts/);
});

test("Phase 6 generates validated robots, isolates robot failures, and keeps the 3D tab clickable", async () => {
  const [
    implementation,
    decision,
    design,
    validate,
    generate,
    bindings,
    partsThree,
    nextConfig,
    styles,
    packageJson,
  ] = await Promise.all([
    readFile(new URL("../app/api/ai/generate/implementation.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/ai/decision.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/ai/design.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/ai/validate.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/ai/generate.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/bindings.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/robot-parts-three.ts", import.meta.url), "utf8"),
    readFile(new URL("../next.config.ts", import.meta.url), "utf8"),
    readFile(globalStylesUrl, "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);

  // Route integration: robot stage runs after circuit success and merges warnings.
  assert.match(implementation, /decideRoboticsStage\(\{/);
  assert.match(implementation, /generateRobotForCircuit\(\{/);
  assert.match(implementation, /action: RoboticsStageDecision\["action"\]/);
  assert.match(implementation, /runRoboticsGenerationStage\(/);
  assert.match(implementation, /robotStage\.robotics/);
  assert.match(implementation, /\.\.\.finalEnvelope\.warnings, \.\.\.robotStage\.warnings/);
  assert.match(implementation, /type GenerationProgressStage = [^;]*"robot"/);
  assert.match(implementation, /options\.onProgress\?\.\("robot"/);
  assert.match(implementation, /stageLabel: request\.stageLabel/);
  assert.match(implementation, /repairAttempt: request\.repairAttempt/);
  assert.match(implementation, /onProviderUsage: options\.onProviderUsage/);
  assert.match(implementation, /keepPrevious[\s\S]*?previous 3D robot model was kept/);
  assert.match(implementation, /3D robot not generated:/);

  // Decision rules: robot prompts + servos, no-servo warning, edits keep/repair/remove.
  assert.match(decision, /action: "generate", reason: "new-robot"/);
  assert.match(decision, /action: "skip",\s*reason: "no-servos"/);
  assert.match(decision, /No servo components are in the generated circuit/);
  assert.match(decision, /action: "keep",\s*reason: "unrelated-edit"/);
  assert.match(decision, /action: "edit",\s*reason: "binding-changed"/);
  assert.match(decision, /action: "edit",\s*reason: "explicit-robot-edit"/);
  assert.match(decision, /action: "remove",\s*reason: "no-servos"/);
  assert.match(decision, /action: "generate",\s*reason: "invalid-previous-robot"/);
  assert.match(decision, /const EDIT_VERB =/);
  assert.match(decision, /const circuitControlEdit =/);
  assert.match(decision, /remove\|delete\|drop\|detach/);

  // Prompt + schema: mechanical catalog, per-kind schema branches, gripper rule, repair guidance.
  assert.match(design, /ROBOT_MECHANICAL_CATALOG/);
  assert.match(design, /ROBOT_ARCHETYPES/);
  assert.match(design, /ROBOT_PART_FIELD_CONTRACT/);
  assert.match(design, /const PART_OUTPUT_BRANCHES = \[/);
  assert.match(design, /const PART_OUTPUT_SCHEMA = \{\s*anyOf: PART_OUTPUT_BRANCHES,?\s*\}/);
  assert.doesNotMatch(design, /maxItems: ROBOT_MAX_LINKS/);
  assert.doesNotMatch(design, /maxItems: ROBOT_MAX_JOINTS/);
  assert.doesNotMatch(design, /minItems: 1,\s*maxItems: 16/);
  assert.match(design, /const ROBOT_GENERATION_MAX_REPAIR_ATTEMPTS = 3/);
  assert.match(design, /ROBOT_GENERATION_MAX_OUTPUT_TOKENS = 24_576/);
  assert.match(design, /fasteners use length\/radius, never height/);
  assert.match(design, /DEFAULT GRIPPER RULE/);
  assert.match(design, /PURELY MECHANICAL 3D ROBOT/);
  assert.match(design, /Never include servos, motors, PCBs, boards, LEDs/);

  // Deterministic validation: bindings, gripper, geometry, electronics, MJCF + MuJoCo probe.
  assert.match(validate, /compileRobotToMjcf\(robot\)/);
  assert.match(validate, /import\("@mujoco\/mujoco"\)/);
  assert.match(validate, /mj_step\(model, data\)/);
  assert.match(validate, /data\?\.delete\(\)/);
  assert.match(validate, /model\?\.delete\(\)/);
  assert.match(validate, /must be \$\{expectedOffset\} \(= homeDeg - direction \* 90\)/);
  assert.match(validate, /is electronic: 3D robot parts must be mechanical only/);
  assert.match(validate, /must include exactly one gripper part/);
  assert.match(validate, /at most one gripper part/);
  assert.match(validate, /is not an end link/);
  assert.match(validate, /JOINT_GEOMETRY_TOLERANCE_M = 0\.003/);
  assert.match(validate, /JOINT_AUTO_SNAP_LIMIT_M = 0\.045/);
  assert.match(validate, /function snapSmallJointGaps/);
  assert.match(validate, /const ROOT_AUTO_GROUND_LIMIT_M = 0\.05/);
  assert.match(validate, /function snapSmallRootGroundOffset/);
  assert.match(validate, /function alignClevisBrackets/);
  assert.match(validate, /function linkConnectivityIssues/);
  assert.match(validate, /within \$\{JOINT_GEOMETRY_TOLERANCE_M\} m of its parts/);
  assert.match(design, /REAL-WORLD REFERENCE DESIGNS/);
  assert.match(design, /MeArm/);
  assert.match(design, /Dobot Magician/);
  assert.match(design, /EEZYbotARM Mk2/);
  assert.match(design, /A "bracket" is centered on its origin: height h spans origin\.z/);
  assert.match(design, /depth d spans origin\.y/);
  assert.match(design, /"rotationDeg": \[0, 0, 90\]/);
  assert.match(partsThree, /function createLinkLocalGroup/);
  assert.match(partsThree, /link-hub/);
  assert.match(validate, /child link parts must start at or touch \(0,0,0\)/);
  assert.match(generate, /for \(let attempt = 0; attempt <= maxRepairs; attempt \+= 1\)/);
  assert.match(generate, /robotRepairInstructions\(lastIssues\)/);
  assert.match(generate, /rejectedResponse = response\.content\.slice\(0, 24_000\)/);
  assert.match(generate, /rejectedResponse,/);
  assert.match(generate, /kind: "truncated"/);
  assert.match(generate, /reason: "provider"/);

  // Server runtime: keep MuJoCo external so its sibling wasm resolves on Node.
  assert.match(nextConfig, /serverExternalPackages: \["@mujoco\/mujoco", "occt-import-js", "brepjs", "occt-wasm"\]/);

  // Generic servo fallback accepts ground-symbol returns like the simulator does.
  assert.match(bindings, /endpoint\.boardId === "ground"\s*\|\|\s*getBoardProfile\(endpoint\.boardId\)\?\.groundPins\.includes\(endpoint\.pin\)/);

  // Responsive fix: at narrow canvas widths hide zoom controls instead of overlapping the view switch.
  const narrowToolbar = styles.match(/@container schematic \(max-width: 440px\) \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(narrowToolbar, "narrow-canvas toolbar container rule should exist");
  assert.match(narrowToolbar, /grid-template-areas:\s*"tools title"/);
  assert.match(narrowToolbar, /\.zoom-controls \{ display: none; \}/);

  const testScript = JSON.parse(packageJson).scripts.test;
  assert.match(testScript, /lib\/robotics\/ai\/decision\.test\.ts/);
  assert.match(testScript, /lib\/robotics\/ai\/design\.test\.ts/);
  assert.match(testScript, /lib\/robotics\/ai\/validate\.test\.ts/);
  assert.match(testScript, /lib\/robotics\/ai\/generate\.test\.ts/);
});

test("Phase 7 adds the robot inspector, engineering exports, URDF import, and deterministic headless runner", async () => {
  const [
    viewport,
    inspectorComponent,
    inspectorLib,
    urdfLib,
    importLib,
    headlessLib,
    headlessCli,
    styles,
    packageJson,
  ] = await Promise.all([
    readFile(new URL("../app/robot-viewport.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/robot-inspector.tsx", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/inspector.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/urdf.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/urdf-import.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/headless.ts", import.meta.url), "utf8"),
    readFile(new URL("../scripts/robot-simulate.ts", import.meta.url), "utf8"),
    readFile(globalStylesUrl, "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);

  // Inspector edits: material/mass/friction, limits/home/damping, servo model/torque/speed.
  assert.match(viewport, /<RobotInspector[\s\S]*?model=\{model\}[\s\S]*?onModelCommit=\{onModelCommit\}[\s\S]*?notice=\{inspectorNotice\}[\s\S]*?onNotice=\{setInspectorNotice\}/);
  assert.match(inspectorComponent, /commitLinkMaterial\(model, link\.id/);
  assert.match(inspectorComponent, /commitLinkMass\(model, link\.id/);
  assert.match(inspectorComponent, /commitLinkFriction\(model, link\.id/);
  assert.match(inspectorComponent, /commitJointLimits\(model, joint\.id/);
  assert.match(inspectorComponent, /commitJointHome\(model, joint\.id/);
  assert.match(inspectorComponent, /commitJointDamping\(model, joint\.id/);
  assert.match(inspectorComponent, /commitServoModel\(model, joint\.id/);
  assert.match(inspectorComponent, /commitServoMaxTorque\(model, joint\.id/);
  assert.match(inspectorComponent, /commitServoMaxSpeed\(model, joint\.id/);
  assert.match(inspectorComponent, /mass in kilograms/);
  assert.match(inspectorComponent, /minimum limit in degrees/);
  assert.match(inspectorComponent, /servo model/);
  assert.match(inspectorComponent, /max speed in degrees per second/);
  assert.match(inspectorLib, /export function commitLinkMaterial/);
  assert.match(inspectorLib, /safeParseRoboticsProject\(candidate\)/);
  assert.match(inspectorLib, /delete actuator\.maxTorqueNm/);

  // Export/import controls and pure exporters.
  assert.match(inspectorComponent, /Download MJCF/);
  assert.match(inspectorComponent, /Download URDF \(\.zip\)/);
  assert.match(inspectorComponent, /Download ROS 2 package \(\.zip\)/);
  assert.match(inspectorComponent, /Import URDF \(\.zip\)/);
  assert.match(inspectorComponent, /compileRobotToMjcf\(model\)/);
  assert.match(inspectorComponent, /exportRobotUrdfZip\(model\)/);
  assert.match(inspectorComponent, /exportRos2Package\(model\)/);
  assert.match(inspectorComponent, /await importUrdfZip\(bytes\)/);
  assert.match(inspectorComponent, /onModelCommit\(imported\.robot\)/);
  assert.match(urdfLib, /export function exportRobotUrdfBundle/);
  assert.match(urdfLib, /export function exportRos2Package/);
  assert.match(urdfLib, /<ros2_control name=/);
  assert.match(urdfLib, /mock_components\/GenericSystem/);
  assert.match(urdfLib, /package\.xml/);
  assert.match(urdfLib, /CMakeLists\.txt/);
  assert.match(urdfLib, /display\.launch\.py/);
  assert.match(urdfLib, /view_robot\.rviz/);
  assert.match(urdfLib, /ros2_controllers\.yaml/);
  assert.match(urdfLib, /cirkitra-robot-metadata/);
  assert.match(importLib, /export async function importUrdfZip/);
  assert.match(importLib, /Unsupported URDF joint type/);
  assert.match(importLib, /Unsupported geometry <sphere>/);
  assert.match(importLib, /mesh-only geometry/);
  assert.match(importLib, /MAX_URDF_ZIP_BYTES/);
  assert.match(importLib, /groundImportedRobot/);
  assert.match(headlessLib, /export async function runHeadlessSimulation/);
  assert.match(headlessLib, /new RobotPhysicsSession\(runtime, robot/);
  assert.match(headlessLib, /HEADLESS_OUTPUT_SCHEMA_VERSION/);
  assert.match(headlessCli, /extractRobot/);
  assert.match(headlessCli, /process\.exitCode = 1/);

  // Compact scrollable inspector CSS in the existing physics panel.
  assert.match(styles, /\.robot-inspector-card \{/);
  assert.match(styles, /\.robot-inspector-grid \{/);
  assert.match(styles, /\.robot-inspector-error \{/);
  assert.match(styles, /\.robot-import-input \{/);

  const parsedPackage = JSON.parse(packageJson);
  for (const name of ["inspector", "zip", "urdf", "headless"]) {
    assert.ok(parsedPackage.scripts.test.includes(`lib/robotics/${name}.test.ts`), `${name} tests registered`);
  }
  assert.match(parsedPackage.scripts["robot:simulate"], /scripts\/robot-simulate\.ts/);
});

test("Phase 8 couples servo electrical loads, supply droop, warnings, charts, and closed-loop joint sensors", async () => {
  const [
    studio,
    viewport,
    inspectorComponent,
    inspectorLib,
    electricalLib,
    electricalSimTest,
    sensorsLib,
    sensorsTest,
    schema,
    demoProject,
    simulation,
    protocol,
    worker,
    power,
    devices,
    engine,
    multiBoard,
    styles,
    phase8LabPage,
    packageJson,
  ] = await Promise.all([
    readFile(new URL("../app/studio.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/robot-viewport.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/robot-inspector.tsx", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/inspector.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/electrical.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/electrical-sim.test.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/sensors.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/sensors.test.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/schema.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/demo-project.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/robotics/simulation.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/robot-physics-protocol.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/robot-physics.worker.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/simulator/power.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/simulator/devices.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/simulator/engine.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/simulator/multi-board.ts", import.meta.url), "utf8"),
    readFile(globalStylesUrl, "utf8"),
    readFile(new URL("../app/lab/phase8/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);

  // Single-servo model: voltage-scaled torque/speed, load-dependent current, stall and brownout.
  assert.match(electricalLib, /SERVO_ELECTRICAL_DEFAULTS/);
  assert.match(electricalLib, /export function brownoutFloorFor/);
  assert.match(electricalLib, /export function evaluateServoElectrical/);
  assert.match(electricalLib, /export function evaluateRobotElectrical/);
  assert.match(electricalLib, /export function resolveRobotElectricalSupplies/);
  assert.match(electricalLib, /ROBOT_WEAK_SUPPLY/);
  assert.match(electricalLib, /ROBOT_SERVO_BROWNOUT/);
  assert.match(electricalLib, /ROBOT_SERVO_OVERCURRENT/);
  assert.match(electricalLib, /ROBOT_SERVO_STALL/);
  assert.match(electricalLib, /brownoutHoldoffSec/);
  assert.match(electricalLib, /stallDurationSec/);
  assert.match(electricalLib, /availableTorqueNm = spec\.maxTorqueNm \* torqueScale/);
  assert.match(electricalLib, /spec\.noLoadCurrentA \* speedFraction \+ spec\.stallCurrentA \* torqueLoadFraction/);

  // Circuit DC solver: source series resistance (Thevenin) and servo current branches.
  assert.match(power, /function sourceResistance/);
  assert.match(power, /__source_internal:/);
  assert.match(power, /const SERVO_TYPES = new Set/);
  assert.match(power, /servoLoads: readonly ServoSupplyLoad\[\] = \[\]/);
  assert.match(power, /servo:\$\{servo\.id\}/);
  assert.match(devices, /private smoothServoLoads/);
  assert.match(devices, /private applyServoState/);
  assert.match(devices, /private tickLegacyServos/);
  assert.match(devices, /"Brownout"/);
  assert.match(devices, /"Stalled"/);
  assert.match(devices, /"Over-current"/);
  assert.match(devices, /"Weak supply"/);
  assert.match(devices, /activeServoLoads/);
  assert.match(engine, /setRobotServoLoads\(loads: readonly ServoSupplyLoad\[\] = \[\]\)/);
  assert.match(engine, /this\.robotServoLoads/);
  assert.match(multiBoard, /setRobotServoLoads\(loads: readonly ServoSupplyLoad\[\] = \[\]\): void/);

  // Physics worker: per-drive voltage scaling and angular velocity telemetry.
  assert.match(simulation, /torqueScale\?: number/);
  assert.match(simulation, /speedScale\?: number/);
  assert.match(simulation, /ROBOT_STATE_FLOATS_PER_JOINT = 5/);
  assert.match(simulation, /angularVelocityRadPerSec: jointBuffer\[out \+ 4\]/);
  assert.match(simulation, /actuator\.servo\.maxTorqueNm \* torqueScale/);
  assert.match(simulation, /actuator\.servo\.noLoadSpeedDegPerSec \* speedScale/);
  assert.match(protocol, /angularVelocityRadPerSec/);
  assert.match(worker, /post\(message, \[bodyPoseBuffer\.buffer, jointStateBuffer\.buffer, propPoseBuffer\.buffer, gripperStateBuffer\.buffer\]\)/);

  // Sensor schema, inspector binds, and live project override helpers.
  assert.match(schema, /export interface RobotSensorBinding/);
  assert.match(schema, /sensors\?: RobotSensorBinding\[\]/);
  assert.match(schema, /Sensor component "\$\{componentId\}" is already bound/);
  assert.match(sensorsLib, /ROBOT_ANGLE_SENSOR_TYPES = \["as5600-magnetic-encoder"\]/);
  assert.match(sensorsLib, /export function normalizeSensorAngleDeg/);
  assert.match(sensorsLib, /export function resolveRobotSensorReadings/);
  assert.match(sensorsLib, /export function applyRobotSensorFeedback/);
  assert.match(sensorsLib, /angleDeg === undefined \|\| component\.properties\?\.angleDeg === angleDeg/);
  assert.match(inspectorLib, /export function commitAddSensor/);
  assert.match(inspectorLib, /export function commitRemoveSensor/);
  assert.match(inspectorComponent, /aria-label="Feedback joint"/);
  assert.match(inspectorComponent, /aria-label="Feedback sensor"/);
  assert.match(inspectorComponent, /Bind sensor/);
  assert.match(inspectorComponent, /commitAddSensor\(model, effectiveSensorJoint, effectiveSensorComponent\)/);
  assert.match(inspectorComponent, /commitRemoveSensor\(model, binding\.jointId\)/);
  assert.match(inspectorComponent, /sensorComponents\?: readonly RobotSensorComponentOption\[\]/);
  assert.match(inspectorComponent, /Add an AS5600 magnetic encoder in the schematic/);

  // Studio electrical feedback loop: telemetry -> evaluation -> loads -> circuit, sensors -> live project.
  assert.match(studio, /const robotElectrical = showRobotView/);
  assert.match(studio, /const robotDrives = useMemo/);
  assert.match(studio, /torqueScale: reading\.torqueScale, speedScale: reading\.speedScale/);
  assert.match(studio, /resolveRobotElectricalSupplies\(robotModel, baseProject, snapshot, robotBindings\?\.joints, robotBindings\?\.grippers\)/);
  assert.match(studio, /evaluateRobotElectrical\(\{/);
  assert.match(studio, /simulator\.setRobotServoLoads\(result\.loads\)/);
  assert.match(studio, /applyRobotSensorFeedback\(baseProject, robotModel, jointAngles\)/);
  assert.match(studio, /if \(liveProject !== baseProject\) simulator\.updateProjectLive\(liveProject\)/);
  assert.match(studio, /for \(const warning of robotElectrical\?\.warnings \?\? \[\]\)/);
  assert.match(studio, /getElectricalState: \(\) => robotElectricalRef\.current/);
  assert.match(studio, /getSensorReadings: \(\) => robotSensorStateRef\.current/);
  assert.match(studio, /simulator\.setRobotServoLoads\(\[\]\)/);
  assert.match(studio, /sensorComponents=\{robotSensorComponents\}/);

  // Viewport: warnings, live electrical overlays, and rolling chart; inspector gets sensor options.
  assert.match(viewport, /onTelemetryRef\.current\?\.\(parsed\)/);
  assert.match(viewport, /angularVelocityRadPerSec: message\.jointStateBuffer\[offset \+ 4\]/);
  assert.match(viewport, /\(drive\.torqueScale \?\? 1\)\.toFixed\(3\)/);
  assert.match(viewport, /\(drive\.speedScale \?\? 1\)\.toFixed\(3\)/);
  assert.match(viewport, /aria-label="Electrical warnings"/);
  assert.match(viewport, /data-warning-code=\{warning\.code\}/);
  assert.match(viewport, /data-electrical-warnings=\{String\(electricalWarnings\.length\)\}/);
  assert.match(viewport, /data-joint-current=\{reading \? formatDisplay\(reading\.currentA, 3\) : ""\}/);
  assert.match(viewport, /data-joint-voltage=\{reading \? formatDisplay\(reading\.supplyVoltageV, 3\) : ""\}/);
  assert.match(viewport, /data-electrical-status=\{reading\?\.status \?\? ""\}/);
  assert.match(viewport, /data-sensor-feedback=/);
  assert.match(viewport, /data-feedback-joint=\{binding\.jointId\}/);
  assert.match(viewport, /aria-label="Electrical chart joint"/);
  assert.match(viewport, /className="robot-chart-svg"/);
  assert.match(viewport, /className="robot-chart-line is-target"/);
  assert.match(viewport, /className="robot-chart-line is-angle"/);
  assert.match(viewport, /className="robot-chart-line is-torque"/);
  assert.match(viewport, /className="robot-chart-line is-current"/);
  assert.match(viewport, /className="robot-chart-line is-voltage"/);
  assert.match(viewport, /data-electrical-chart="true"/);
  assert.match(viewport, /sensorComponents=\{sensorComponents\}/);
  assert.match(viewport, /CHART_MAX_POINTS = 72/);

  // CSS keeps warning, sensor, electrical rows, and chart compact in the existing panels.
  assert.match(styles, /\.robot-warning-list \{/);
  assert.match(styles, /\.robot-warning-list li\[data-warning-code="ROBOT_SERVO_BROWNOUT"\]/);
  assert.match(styles, /\.robot-sensor-feedback-list \{/);
  assert.match(styles, /\.robot-sensor-row \{/);
  assert.match(styles, /\.robot-joint-electrical \{/);
  assert.match(styles, /\.robot-electrical-chart \{/);
  assert.match(styles, /\.robot-chart-tabs \{/);
  assert.match(styles, /\.robot-chart-svg \{/);
  assert.match(styles, /\.robot-chart-line\.is-voltage \{/);

  // Reproducible Phase 8 scenarios and dev lab.
  assert.match(demoProject, /export function createRoboticsClosedLoopDemoProject/);
  assert.match(demoProject, /export function createRoboticsElectricalDemoProject/);
  assert.match(demoProject, /ROBOTICS_CLOSED_LOOP_SKETCH/);
  assert.match(demoProject, /as5600-magnetic-encoder/);
  assert.match(demoProject, /elbow_sensor/);
  assert.match(demoProject, /robot\.sensors = \[\{ componentId: "elbow_sensor", jointId: "elbow" \}\]/);
  assert.match(demoProject, /outputResistance: strong \? 0\.05 : 1\.2/);
  assert.match(phase8LabPage, /createRoboticsElectricalDemoProject\(scenario\)/);
  assert.match(phase8LabPage, /\["weak", "strong", "stall", "closed-loop"\]/);

  // Integration tests cover all four gate scenarios with real MuJoCo + circuit stepping.
  assert.match(electricalSimTest, /weak supply browns out while lifting/);
  assert.match(electricalSimTest, /stronger supply fixes the same lift command/);
  assert.match(electricalSimTest, /stalled servo draws high current/);
  assert.match(electricalSimTest, /closed-loop sketch reads the AS5600 joint feedback/);
  assert.match(electricalSimTest, /new RobotPhysicsSession\(runtime, robot\)/);
  assert.match(sensorsTest, /inspector helpers add and remove feedback sensors/);

  const parsedPackage = JSON.parse(packageJson);
  for (const name of ["electrical", "sensors", "electrical-sim"]) {
    assert.ok(parsedPackage.scripts.test.includes(`lib/robotics/${name}.test.ts`), `${name} tests registered`);
  }
});

test("left and right side panels can be minimized to rails and restored", async () => {
  const [source, styles] = await Promise.all([
    readFile(studioUrl, "utf8"),
    readFile(globalStylesUrl, "utf8"),
  ]);

  assert.match(source, /const COLLAPSED_PANEL_WIDTH = 28/);
  assert.match(source, /const \[leftPanelCollapsed, setLeftPanelCollapsed\] = useState\(false\)/);
  assert.match(source, /const \[rightPanelCollapsed, setRightPanelCollapsed\] = useState\(false\)/);
  assert.match(source, /"--workspace-left-width": leftPanelCollapsed \? `\$\{COLLAPSED_PANEL_WIDTH\}px` : "var\(--left-panel-width\)"/);
  assert.match(source, /"--workspace-right-width": rightPanelCollapsed \? `\$\{COLLAPSED_PANEL_WIDTH\}px` : "var\(--right-panel-width\)"/);
  assert.match(source, /restoredLeftCollapsed = layout\.leftCollapsed === true/);
  assert.match(source, /restoredRightCollapsed = layout\.rightCollapsed === true/);
  assert.match(source, /leftCollapsed: leftPanelCollapsed,\s*rightCollapsed: rightPanelCollapsed/);
  assert.match(source, /className=\{`parts-panel \$\{leftPanelCollapsed \? "is-collapsed" : ""\}/);
  assert.match(source, /className=\{`ai-panel \$\{rightPanelCollapsed \? "is-collapsed" : ""\}/);
  assert.match(source, /onClick=\{\(\) => setLeftPanelCollapsed\(true\)\}/);
  assert.match(source, /onClick=\{\(\) => setLeftPanelCollapsed\(false\)\}/);
  assert.match(source, /onClick=\{\(\) => setRightPanelCollapsed\(true\)\}/);
  assert.match(source, /onClick=\{\(\) => setRightPanelCollapsed\(false\)\}/);
  assert.match(source, /aria-label="Minimize Components panel"/);
  assert.match(source, /aria-label="Expand Components panel"/);
  assert.match(source, /aria-label="Minimize AI and Inspector panel"/);
  assert.match(source, /aria-label="Expand AI and Inspector panel"/);
  assert.match(source, /<span className="panel-rail-label">Components<\/span>/);
  assert.match(source, /<span className="panel-rail-label">\{sideTab === "assistant" \? "AI assistant" : "Inspector"\}<\/span>/);

  assert.match(styles, /grid-template-columns: var\(--workspace-left-width, var\(--left-panel-width\)\) minmax\(420px, 1fr\) var\(--workspace-right-width, var\(--right-panel-width\)\)/);
  assert.match(styles, /@media \(min-width: 721px\) \{[\s\S]*?\.parts-panel\.is-collapsed > :not\(\.panel-rail-toggle\),\s*\.ai-panel\.is-collapsed > :not\(\.panel-rail-toggle\) \{ display: none !important; \}/);
  assert.match(styles, /\.panel-rail-label \{ writing-mode: vertical-rl/);
  assert.match(styles, /\.side-tabs \{ display: grid; grid-template-columns: 1fr 1fr 34px;/);
  assert.match(styles, /@media \(max-width: 720px\) \{[\s\S]*?\.panel-collapse-button \{ display: none; \}/);
});

test("simulation UI updates are throttled and static editor subtrees are memoized for smooth rendering", async () => {
  const [studio, viewport, potInputs, nextConfig] = await Promise.all([
    readFile(studioUrl, "utf8"),
    readFile(new URL("../app/robot-viewport.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/robot-pot-inputs.tsx", import.meta.url), "utf8"),
    readFile(new URL("../next.config.ts", import.meta.url), "utf8"),
  ]);

  // The 60 Hz simulator publishes internally; React snapshots flush at ~20 Hz,
  // with immediate flushes for status changes and paused steps.
  assert.match(studio, /const UI_SNAPSHOT_INTERVAL_MS = 50/);
  assert.match(studio, /let pending: SimulatorSnapshot \| null = null/);
  assert.match(studio, /if \(statusChanged \|\| next\.status !== "running" \|\| now - lastFlush >= UI_SNAPSHOT_INTERVAL_MS\)/);
  assert.match(studio, /window\.setTimeout\(flush, UI_SNAPSHOT_INTERVAL_MS - \(now - lastFlush\)\)/);
  assert.match(studio, /setSnapshot\(next\)/);

  // MultiBoardSimulator already solves internally in advance(); no duplicate
  // per-frame solveCircuit + applyCircuitState publish.
  assert.doesNotMatch(studio, /simulator\.applyCircuitState\(/);
  assert.match(studio, /if \(accumulator >= SIMULATION_STEP\) \{\s*simulator\.advance\(accumulator\);\s*accumulator = 0;\s*\}/);

  // Heavy static sections are cached instead of rebuilt on every simulator tick.
  assert.match(studio, /const handleAddPart = useCallback/);
  assert.match(studio, /const partsList = useMemo\(\(\) => parts\.map/);
  assert.match(studio, /const codeEditor = useMemo\(\(\) => \(/);
  assert.match(studio, /\{bottomTab === "code" && codeEditor\}/);
  assert.match(studio, /const SchematicComponentNode = memo\(function SchematicComponentNode/);
  assert.match(studio, /function schematicComponentPropsEqual/);
  assert.match(studio, /const wireNodes = useMemo\(\(\) => project\.connections\.map/);
  assert.match(studio, /\{wireNodes\}/);
  assert.match(potInputs, /export const RobotPotInputs = memo\(function RobotPotInputs/);

  // Electrical telemetry updates Studio state only when drive scaling or
  // warning text changes; live readings render inside the viewport.
  assert.match(studio, /const robotElectricalSignatureRef = useRef\(""\)/);
  assert.match(studio, /const summarySignature = `\$\{driveSignature\}#\$\{warningSignature\}`/);
  assert.match(studio, /if \(robotElectricalSignatureRef\.current !== summarySignature\) \{/);
  assert.match(studio, /supplies=\{robotSupplies\}/);
  assert.match(viewport, /supplies\?: Readonly<Record<string, RobotElectricalSupply>> \| null/);
  assert.match(viewport, /const \[liveElectrical, setLiveElectrical\] = useState<RobotElectricalResult \| null>\(null\)/);
  assert.match(viewport, /const electricalResult = evaluateRobotElectrical\(\{/);
  assert.match(viewport, /setLiveElectrical\(electricalResult\)/);
  assert.match(viewport, /const displayElectrical = liveElectrical \?\? electrical/);

  // Strict Mode double-renders are dev-only noise for this render-heavy editor.
  assert.match(nextConfig, /reactStrictMode: false/);
});
