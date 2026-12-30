# Robotics 3D — Preview-Browser Verification Log

Each UI phase ends only after the running app has been exercised in the preview browser against the local
development server, live values have been asserted from DOM/debug hooks, screenshots have been reviewed, and
console/network health has been checked. Evidence screenshots live under `work/robotics-verification/phase-N/`.

Environment: local `npm run dev` (`http://localhost:3000`), `CIRKITRA_LOCAL_PREVIEW=true` from `.env.local`,
dev preview flag `NEXT_PUBLIC_ROBOTICS_DEV_PREVIEW=1` for Phase 2–3 fixture runs. Browser viewport ≈ 706×705 CSS px
(882 device px at 125% scale), so the responsive toolbar layout was exercised as well as desktop defaults.

---

## Phase 2 — Static 3D viewport (fixture robot)

Date: 2026-12-28. Route: `/studio?project=6b7faa32-3d41-48bd-9749-245b9d09511f` (Traffic Light project, local preview).

**Spike decision:** `urdf-loader@0.13.1` rejected — `loader.parse('<robot…>')` throws `Document is not defined`
in Node (relies on browser `DOMParser`), which breaks the headless-test requirement. Path B chosen: direct
three.js scene construction from `RoboticsProject` + `lib/robotics/kinematics.ts` as the single FK source
(also keeps the production dependency to `three` alone). `urdf-loader` removed from `package.json`.

| Scenario | Steps | Expected | Observed | Screenshot | Result |
|---|---|---|---|---|---|
| Open 3D tab | Open studio, click `3D Robot` tab | Viewport mounts, WebGL ready | `data-viewport-status="ready"`, `data-robot-links="3"`, canvas 706×367 CSS px, lazy chunks `app_robot-viewport_tsx_*.js` + `node_modules_three_*.js` loaded | `work/robotics-verification/phase-2/static-fixture-home.png` | PASS |
| Home pose & debug hooks | `window.__cirkitraRobot.getPose()` via evaluate | Matches `solveRobotPose(PAN_TILT_2DOF, home)`: base [0,0,0], yaw_stage [0,0,0.04] with quat [0,0,0.7071,0.7071], head [0,0,0.1] with quat [0,0,0.7071,0.7071] (yaw home 90°, tilt 0°) | Exact match; all pose values finite | (same screenshot) | PASS |
| Joint panel values | Read `[data-joint-id]` rows | `yaw 90.0°`, `tilt 0.0°`, statuses bound/idle | `yaw:90.0:idle`, `tilt:0.0:idle`; panel shows Pan (yaw) 90.0°, Tilt 0.0° | (same screenshot) | PASS |
| Visual review (B1–B5) | Inspect screenshot | Base on ground plane, turret attached, camera head attached at tilt joint, no floating links, sensible proportions, visible materials, camera frames whole robot | Confirmed visually: three links connected, metallic/blue palette, grid floor, caption and overlays legible | (same screenshot) | PASS |
| Zoom + Reset view | Dispatch wheel zoom on canvas (deltaY −480), screenshot; click `Reset view`, screenshot | Zoom changes framing; Reset restores initial framing | Zoomed view enlarged; Reset returned to identical initial framing | reviewed in session | PASS |
| Tab switching | Click `Schematic`, verify `.schematic-grid` visible and robot viewport unmounted, return to `3D Robot` | Schematic functions; 3D remounts cleanly | `hasSchematic: true`, `hasRobot: false` after switch; 3D re-ready after return | reviewed in session | PASS |
| Console / network | `console(level:error)` on fresh tab; network list | 0 errors, lazy chunk requests succeed | 0 errors on fresh tab; viewport + three chunks requested separately from studio main bundle | — | PASS |

**Issues found & fixed during Phase 2 verification:**
1. First render overlapped the toolbar: the view-switch title block was forced visible over the container-query
   toolbar layout, and the mobile toolbar grid had mismatched area column counts (`"tools title zoom"` vs
   `"panels panels"`). Fixed responsive CSS rules for `.canvas-title`, `.view-switch`, toolbar grid areas at
   `@container`/`@media` breakpoints. Re-verified with screenshots (toolbar 72 px, viewport starts below it,
   overlays inside viewport bounds).
2. Caption second line and hint were hidden at ≤720 px; removed the hiding so the "Kinematic preview" caption and
   interaction hint stay visible. Re-verified.

**Verdict: PASS** — static viewport, orbit/zoom/reset, overlays, lazy loading, and console/network health verified.

---

## Phase 3 — Live 2D→3D bridge (fixture circuit + robot)

Date: 2026-12-28. Fixture: `work/robotics-verification/fixtures/pan-tilt-live.aics` — Arduino Uno + two `sg90-servo`
(`servo1` on D9, `servo2` on D10) + potentiometer on A0, sketch maps pot to `pan.write(map(v,0,1023,30,150))` and
`tilt.write(180 - a)`, robot = `2-DOF Pan-Tilt` bound to `servo1`/`servo2`. Imported through the studio's real
Import file input in the preview browser (`filters passed`, toast "Project imported"). Initial pot value = 100.
Expected mapping: pot 100 → servo pan 150 → yaw 150°; tilt servo 30 → tilt joint `-90 + 30 = -60°`.
Pot 0 → pan 30 → yaw 30°; tilt servo 150 → tilt joint 60°.

| Scenario | Steps | Expected | Observed | Screenshot | Result |
|---|---|---|---|---|---|
| Idle / home | Switch to `3D Robot` before running | Joints at home (`yaw 90`, `tilt 0`), unbound-attached status | `angles {yaw:90, tilt:0}`, rows `90.0° servo-not-attached`, `0.0° servo-not-attached` (sketch has not called `attach` yet); canvas ready; pose finite; base at origin | `work/robotics-verification/phase-3/home-idle.png` | PASS |
| Run → mapped targets (pot 100) | Click visible `Run simulation`; wait for settle | `yaw = clamp(0 + 150) = 150`, `tilt = clamp(-90 + 30) = -60`; both active; pose updates | Commands `yaw active target 150`, `tilt active target -60`; angles settled exactly `{yaw: 150, tilt: -60}`; rows `150.0° active`, `-60.0° active`; pose finite; head quat changed, base stayed `[0,0,0]` | `work/robotics-verification/phase-3/pot100-settled.png` | PASS (≤±0.05°) |
| Smooth monotonic motion | Reset → set speed 1 → sample joint angles every rAF for ~1.2 s after Run | Monotonic approach, no overshoot, per-frame delta ≤ 240°/s × dt (capped 0.05 s → 12°/frame) | 32 samples: `yaw` strictly non-decreasing 90→150, `tilt` non-increasing 0→-60; max per-frame jump with clamped dt = **12.00°** (= 240 × 0.05); settled at target; no oscillation | reviewed in session | PASS |
| Pause mid-motion holds | Reset → Run → click `Pause` at ~141 ms → sample 60 frames (~500 ms) | Freeze at current mid-pose, no invented motion | Froze at `yaw 100.01°`, `tilt -10.01°` and stayed identical across 60 consecutive samples while `status: paused` | reviewed in session | PASS |
| Resume continues | Click visible Resume/Run from mid-pause | Continues smoothly to target | Resumed `status: running`, settled at `{yaw:150, tilt:-60}` | reviewed in session | PASS |
| 2× speed rate | Reset → set speed select to 2 (React change event) → Run, sample | Rate doubles vs 1× | `playbackSpeed: 2`; max per-frame jump **24.00°** (= 2 × 12° cap), monotonic, reached `{150,-60}` | reviewed in session | PASS |
| Reset returns home | Click Reset control (`title="Reset"`, hidden by app's ≤720 px responsive rule; invoked via its DOM button) | `status idle`, angles exactly home | `angles {yaw:90, tilt:0}`, `status idle`, `timeMs 0`, commands inactive | reviewed in session | PASS |
| Step while paused | From idle click Step (`title="Step"`, same responsive caveat) → wait 600 ms | Paused, one instruction executed, display holds previous angles (parity with 2D hold-on-pause rule) | `status paused`; `yaw` command became active target 90 (attach executed), `tilt` still `servo-not-attached`; angles stayed `{90,0}` over 600 ms — deterministic, no invented motion | reviewed in session | PASS |
| Potentiometer input via UI | Switch to Schematic → select pot on canvas → Inspector → set `Position (%)` 100 → 0 → back to 3D → Reset → Run | Targets follow sketch: yaw 30, tilt 60; arm moves to new pose | Commands `yaw target 30`, `tilt target 60`; settled exactly `{yaw:30, tilt:60}`; rows `30.0° active`, `60.0° active`; screenshot shows arm counter-rotated/tilted with links attached | `work/robotics-verification/phase-3/pot0-settled.png` | PASS |
| Fault: unwired servo | Import fixture with `servo2` SIG wire removed → Run | Tilt reports `servo-not-wired`, holds pose, never invents motion; yaw still active | `tilt` → `{active:false, reason:"servo-not-wired"}`, angle stayed `0.0°`; `yaw` active, moved toward 150°; panel row shows `Servo not wired`; no crash | `work/robotics-verification/phase-3/unwired-servo-fault.png` | PASS |
| Visual review (B1–B5) | Review all four screenshots | Links attached at every pose, correct pivots (yaw about vertical, tilt about head pivot), base fixed, sane proportions, no clipping/invisible meshes | All confirmed: camera head + lens stay attached while yawing/tilting; base + turret stay on ground plane; no detached geometry or flicker observed | phase-3 screenshots | PASS |

Console/network: only errors observed were three `401` responses to Supabase `POST /rest/v1/projects` cloud-save
attempts — expected in `CIRKITRA_LOCAL_PREVIEW=true` (no Firebase session), unrelated to robotics. Lazy viewport
chunks and `/api/compile` succeeded; no WebGL/CSP errors.

Notes: at the test browser's 706 px CSS width the app's existing responsive rules hide Reset/Step/speed controls
(`.control-button` etc.); those controls were exercised through their real DOM buttons while Play/Pause was clicked
directly. No studio or 2D servo code was altered in this phase.

**Verdict: PASS** — live mapping, smooth motion, pause/reset/step/speed semantics, pot input, fault status, and visuals
verified in the preview browser; numeric values match the bridge formula within ±0.05°.

---

## Phase 4 — Real AI generation (circuit + robot) through the studio UI

Date: 2026-12-28. Dev server running WITHOUT `NEXT_PUBLIC_ROBOTICS_DEV_PREVIEW` (real `project.robotics` only), real
`GEMINI_API_KEY`, local preview. Each prompt was typed into the studio AI assistant (Build mode) and submitted with
the Build button; results inspected via the live UI + `window.__cirkitraRobot` debug hooks.

### Issues found during live runs (fixed before PASS)
1. **Gemini HTTP 400 INVALID_ARGUMENT: "schema produces a constraint that has too many states for serving"** —
   the first robotics `responseJsonSchema` used nested `minItems`/`maxItems` bounds. Removed all array length
   constraints from the provider schema (bounds remain enforced by `safeParseRoboticsProject` + repair loop); the
   same prompt then produced a valid robot on the first provider attempt (verified via
   `work/debug-robotics-gen.ts` and re-run in UI).
2. **Transient Gemini 503 on the optional robotics call** — the stage originally failed fast, discarding a valid
   circuit's robot (warning "circuit is ready, but the 3D robot model could not be generated"). Added bounded
   transient retry for 408/429/5xx/network errors (2 retries, 2 s/5 s backoff, deadline-aware) plus a one-line
   `[ai-robotics-stage]` server log on failure. After the fix, P1 succeeded through the UI.

| Prompt | Circuit result | Robotics result | Live motion / checks | Screenshot | Result |
|---|---|---|---|---|---|
| **P1** "Create a new 2-DOF pan-tilt camera mount with two servos controlled by a potentiometer." | Arduino Uno + pot (A0) + 2 `servo` on D9/D10; sketch maps A0 0..1023 → 0..180 and writes both servos | `project.robotics` "2-DOF Pan-Tilt Camera Mount": 3 links (base, yaw_stage, head), 2 joints (yaw limits 0..180/offset 0/axis Z; tilt -90..90/offset -90/axis X), actuators `servo1`/`servo2`; top-level `robotics` mirrors project field | Home pot 50 → active targets yaw 90 / tilt 0; pot 100 → exact `{yaw:180, tilt:90}`, rows active; pot 0 → exact `{yaw:0, tilt:-90}`, rows active; links stayed connected at both extremes; base fixed; no console/WebGL errors from robotics | `phase-4/p1-pan-tilt-90-0.png`, `p1-pan-tilt-pot100-180-90.png`, `p1-pan-tilt-pot0-0--90.png` | PASS |
| **P2** "Create a new 3-DOF robot arm with three servos and a push button." | Uno + 3 `servo` (D9–D11) + push button D2 (INPUT_PULLUP); sketch cycles 3 modes on press | "3-DOF Robot Arm": links base, turret, upper_arm, forearm; joints waist/shoulder/elbow bound to `servo1`/`servo2`/`servo3`, limits 0..180, home 90, axes Z/Y/Y | Running mode 0 → all 3 active at 90/90/90, arm renders connected (turret, horizontal upper arm, hanging forearm); pressed button in Inspector (down+up edge) → mode 1 targets 45/120/60 and settled exactly `{waist:45, shoulder:120, elbow:60}`, rows active; visually connected at both poses | `phase-4/p2-3dof-arm-mode0.png`, `p2-3dof-arm-button-mode1.png` | PASS |
| **P3** "Create a new robot arm with 3 servos and a gripper controlled by a potentiometer." | Uno + pot + 3 `servo` (D9–D11); sketch maps A0 to all three | "3-DOF Arm with Gripper": base, turret, upper_arm, gripper link (gray body + two orange finger boxes); joints waist/shoulder/gripper_joint bound `servo1`/`servo2`/`servo3` | Running at pot 50 → active 0/0/90, upright arm with gripper visual attached; pot 100 → exact `{waist:90, shoulder:90, gripper_joint:180}`; links attached, gripper visible at top, base fixed | `phase-4/p3-arm-gripper-home.png`, `p3-arm-gripper-pot100.png` | PASS |
| **P4** "Create a new circuit that blinks an LED every second." | Uno + resistor + LED blink | No robotics stage (non-robotics prompt), no `robotics` field, **no `3D Robot` tab**; generation flow unchanged | `hasRobotics:false`, `has3dTab:false`, warning list empty of robotics text | — | PASS |
| **P5** "Create a new robot arm with DC motors only." | Uno + LED + resistor + DC motor circuit generated normally | No robot; warning shown: "A 3D robot needs at least one servo component in the circuit; no 3D robot model was generated."; no `3D Robot` tab | `hasRobotics:false`, `has3dTab:false`, warning present in chat meta | — | PASS |
| **P6** Robotics stage failure (non-fatal) | Covered by `route.test.ts`: mocked robotics HTTP 503 returns 200 with validated circuit, warning "The circuit is ready, but the 3D robot model could not be generated.", no robotics field; and by the pre-fix live failure above which showed the circuit remained fully usable | — | — | — | PASS (mocked) |

Notes:
- P1 was attempted twice before the fixes above (first: provider schema 400; second: robotics 503) and succeeded after
  them; P2–P5 each succeeded on their first browser run after the fixes. **Post-fix browser generation success: 4/4
  robotics+circuit runs + 2/2 negative runs.**
- Debug object `window.__cirkitraRobot` now also exposes `getProject()` in development for verification/debugging.
- Initial pre-fix P1 failure used `globalThis.fetch` mocks? no — real provider; the fix was confirmed by re-running the
  same prompt in the UI and by `work/debug-robotics-gen.ts` against the captured generated project.

**Verdict: PASS** — real prompts produce validated circuits plus bound 3D robots, live motion/inputs work, negative
prompts degrade exactly as planned, and every rendered robot was visually reviewed and looked sane.

---

## Phase 5 — Persistence, export/import, edits, and fault editing

Date: 2026-12-28. Same dev server/browser session. Robot project: "Pan-Tilt Servo Controller" generated from the P1
prompt (`project.robotics.name = "2-DOF Pan-Tilt Camera Mount"`, 3 links / 2 joints, actuators `servo1`/`servo2`).

| Scenario | Steps | Expected | Observed | Screenshot / artifact | Result |
|---|---|---|---|---|---|
| Hard reload persistence | Reload tab (`ignoreCache`) → open studio project | Client cache restores project incl. `robotics`; 3D tab present and renders | Restored `Pan-Tilt Servo Controller`, `hasRobotics:true`, `2-DOF Pan-Tilt Camera Mount`; `3D Robot` tab ready (`status: ready`, 3 links/2 joints), home angles shown | `phase-5/reload-restored-robot.png` | PASS |
| `.aics` export | Click `Export` button (DOM; hidden at ≤1180 px responsive width) | Downloaded file contains project + robotics | Captured `pan-tilt-servo-controller.aics` (5,983 bytes); JSON parse confirms `robotics` with 2 joints/3 links | `phase-5/exported-pan-tilt-servo-controller.aics` | PASS |
| `.aics` import round-trip | Import `pan-tilt-live.aics` fixture via file input (studio switches to "Pan Tilt Robot Fixture"/"2-DOF Pan-Tilt"), then import the exported file via the same input | Export restores original project + robot and it moves | After fixture import: `Pan Tilt Robot Fixture`, model `2-DOF Pan-Tilt`. After exported-file import: `Pan-Tilt Servo Controller`, `2-DOF Pan-Tilt Camera Mount`, 3D ready; Run → bound joints active (90°/90°), arm rendered | `phase-5/aics-import-restored-robot.png` | PASS |
| Unrelated edit keeps robot (no robotics call) | Prompt "Also add an LED on pin 13 with a 220 ohm resistor in series to ground." | Circuit adds resistor + LED; robotics JSON stays byte-identical; no regeneration call | Chat explains LED/resistor added; components gained `resistor1:resistor`,`led1:led`; `robotics` string before and after identical (`2-DOF Pan-Tilt Camera Mount`); chat meta has no robotics warning | — | PASS |
| Robot-intent edit regenerates robot | Prompt "Make the robot arm taller." | Robotics stage runs with previous model; updated geometry still structurally valid + bound; circuit remains valid | `robotics` updated to "Taller 2-DOF Pan-Tilt Camera Mount": base box height 0.04→0.06, yaw_stage height 0.06→0.12, joint origins 0.04→0.06 and 0.06→0.12; both actuators still `servo1`/`servo2`; circuit validation passed; rendered model visibly taller (see deleted-servo screenshot) | `phase-5/deleted-bound-servo-missing-status.png` shows taller base/turret | PASS |
| Delete bound servo component | Select "Pan Servo" on schematic → press Delete; open 3D Robot | App stable; robot persists; yaw joint reports `component-missing`, holds pose; tilt untouched | `servo1` removed from components; `hasRobotics:true`; rows `yaw:90.0:component-missing`, `tilt:90.0:servo-not-attached` (tilt unattached only because simulation was idle after edit); model still rendered; toast "Component removed"; console had only expected local-preview Supabase 401s | `phase-5/deleted-bound-servo-missing-status.png` | PASS |
| Rename project | Edit project-name input to "Pan-Tilt Servo Controller Renamed" | Name updates; robotics + model unchanged | `name` updated; `roboticsName`/`modelName` still "Taller 2-DOF Pan-Tilt Camera Mount"; rows statuses preserved | — | PASS |
| Old project without robotics | Clear the local project cache key for project `6b7faa32…`, reload studio project (server copy = Traffic Light) | Opens unchanged; no robotics; no 3D tab | `Traffic Light with 3 LEDs`, 8 components, `hasRobotics:false`, `has3dTab:false` | — | PASS |

Note: because local preview has no Firebase session, browser cloud-save attempts return 401 (expected); persistence in
this verification is via the studio's client cache path (`localStorage` `ai-circuit-studio.account-project.v1:*`)
which stores the whole project JSON including `robotics`. Supabase upserts send `serializeJson(latestProject)` (whole
project), so the same field travels to the server when authenticated; covered structurally by
`lib/robotics/project-integration.test.ts`.

**Verdict: PASS** — robot models persist across reload, round-trip through `.aics`, survive unrelated edits and
renames, regenerate on robot edits, and degrade gracefully when a bound servo is removed; old projects are
unaffected.

---

# Visual Overhaul (Realistic Hardware Kit + Studio Renderer)

Date: 2026-12-28. Scope: V0 renderer upgrade → V1 procedural hardware kit + automatic servo joints → V2 schema /
fixtures / AI parts generation → V3 polish → V4 end-to-end verification. Screenshots are under
`work/robotics-verification/visual-overhaul/`.

## What changed

- **Renderer:** `RoomEnvironment` PMREM environment + ACES Filmic tone mapping, fitted shadow-casting key light
  (`PCFShadowMap`, 2048 / 1024 coarse), dark circular studio deck with soft shadows and rim, transparent canvas over
  a radial-gradient backdrop, beveled `RoundedBoxGeometry` primitives.
- **Hardware kit (`lib/robotics/parts.ts` + `app/robot-parts-three.ts`):** procedural `plate`, `link`, `bracket`
  (u/l/pan-tilt), `camera`, `gripper`, `screw`, `standoff` parts with material library (`servo-blue`,
  `servo-black`, `aluminum`, `aluminum-dark`, `acrylic`, `plastic-*`, `pcb-green`, `brass`, `steel`, `rubber`,
  `lens-glass`, LEDs).
- **Automatic servo hardware:** SG90 (blue) / MG996R (black) housing rendered at each joint on the parent link
  (axis-aligned, mounting flange, screws, shaft) and a rotating white horn on the child link (single/double/none,
  optional `servoHardware` override; variant inferred from the wired circuit component via `servoModels`).
- **Schema/fixtures:** `RobotLink.parts[]` added (legacy `geometry[]` kept as fallback); fixtures rewritten to parts
  (pan-tilt camera, 3-DOF aluminum arm, 4-DOF arm with gripper); `LEGACY_GEOMETRY_ROBOT` fallback fixture kept.
- **AI stage:** flat Gemini parts schema + catalog prompt (real dimensions, materials, placement/scale rules),
  handler rule `joints ≤ servos`, validator requires parts for generated models, optional part dimensions default
  instead of failing.

## Visual review (preview browser, fresh screenshots)

| Scenario | Observed | Screenshot | Result |
|---|---|---|---|
| Before (Phase 3 placeholder) | Flat gray boxes/cylinders, no shadows/reflections, raw grid | `phase-3/pot100-settled.png` | baseline |
| Pan-tilt fixture, first parts pass | Recognizable SG90 blue housing, aluminum pan-tilt bracket + plates with screws, green camera PCB + lens barrel/glass, circular studio deck + shadows/reflections | `visual-overhaul/pan-tilt-first-pass.png` | PASS (lighting later tuned darker/less blown out) |
| Pan-tilt final tuned (AI P1 live) | Softer exposure, darker deck, brushed aluminum, blue servo peeking under turret, mount screws, soft contact shadows; both joints `Moving · bound` at 90°/0°; Run/Pause works | `visual-overhaul/pan-tilt-final-tuned.png` | PASS |
| 3-DOF arm fixture (idle + running) | Aluminum beam links with lightening holes and end hubs, white turret plate + U bracket, blue SG90 at elbow/wrist (bottom), black MG996R body at shoulder, grounded base plate with screws, floor shadow | `visual-overhaul/arm-3dof-fixture.png`, `arm-3dof-fixture-running.png` | PASS |
| 4-DOF arm + gripper fixture | Same arm hardware + dark gripper body, two aluminum fingers with rubber pads, blue wrist SG90 visible, links connected, no floating parts | `visual-overhaul/arm-4dof-gripper-fixture.png` | PASS |
| AI P3 live generation (arm + gripper + pot) | Generated circuit (4 servos) + parts-based robot "4-DOF Arm with Gripper" (plate/bracket/beam/gripper parts), all 4 joints `Moving · bound` at 0°/0°/90°/0°, matches fixture-quality render | `visual-overhaul/ai-p3-arm-gripper-live.png` | PASS |

Visual checklist: beveled edges everywhere; every actuated joint shows a servo housing/horn aligned with its axis;
base plates sit on the deck with contact shadows; materials read distinctly (glossy blue/black servo plastic,
brushed aluminum, PCB green, lens glass, brass/steel screws, rubber pads); orbit/reset/overlays remain usable.

## Live issues found & fixed during V0–V4

1. **`THREE.WebGLShadowMap: PCFSoftShadowMap has been removed`** warning in three.js 0.188 → switched to
   `THREE.PCFShadowMap` (`shadow.radius = 2.5`); warning gone.
2. **AI omitted a secondary numeric field (`thickness`)** on first parts-based pan-tilt attempt → made optional
   secondary dimensions tolerant with builder defaults (link width/thickness/style, bracket width/height/depth/
   thickness, camera/gripper/screw/standoff sizes); next P1 run generated parts successfully.
3. **AI omitted `width` on a gripper/bracket part** on first gripper attempt → same defaults fix.
4. **AI created 4 joints with only 3 servos** (reusing `servo3` for elbow + gripper) → validator rightly rejected
   duplicate binding; added explicit prompt rule that joint count must not exceed the number of distinct servos
   (fixed visual gripper on last link instead of an extra joint). Retry generated a valid 4-servo circuit + 4-DOF
   parts robot.
5. **Initial render too bright / washed-out aluminum** → lowered exposure (1.06→0.98), environment intensity
   (0.82→0.72), key/fill/rim intensities, darkened deck and aluminum palette; re-reviewed pan-tilt/arm/gripper
   screenshots.

Live prompt outcomes after fixes: **P1** pan-tilt camera → parts robot on retry; **P2** 3-DOF arm + button → parts
robot first try (base plate, turret plate + U bracket, two beam links); **P3** arm + gripper + pot → parts robot on
third attempt after fixes above. Unit/integration coverage: `lib/robotics/parts.test.ts` + updated schema,
generation and route robotics tests.

**Verdict: PASS** — rendered robots now read as real hobby hardware (blue/black servo cases, aluminum links with
hubs/holes, brackets/plates with screws, camera lens, gripper with rubber pads) under a studio render, while
kinematics, bindings, AI generation, persistence, and the 772+ test suite remain green.

---

# Mechanical Redesign (v2) — Purely Mechanical Robot Kit + Joint Modules

Date: 2026-12-29. Trigger: review of the v1 screenshot — it read as a "CAD blockout with nice materials" (single flat
planks, floating blue servo boxes, painted-on dot holes, flimsy base, toy gripper). Scope: R0 contract cleanup →
R1 mechanical builders + automatic joint modules → R2 reference fixtures/proportions + browser review → R3 AI
prompt/schema/validator update → R4 docs + verification. Screenshots are under
`work/robotics-verification/mechanical-redesign/`.

**Electronics rule:** the 3D robot is now purely mechanical — no servos, horns, PCBs, camera lenses, LEDs or wires are
modeled. The 2D circuit still contains the real servo components that drive the joints. Legacy saved models using
`camera` parts, `servoHardware` or electronics material ids still parse and render as neutral mechanical geometry.

## Reference basis

| Reference | Structural takeaway applied |
|---|---|
| MeArm / acrylic 4-DOF kits | Rubber feet → bottom deck → brass standoffs → top deck → static bearing ring → toothed rotating platter; shoulder tower; two-jaw gripper with pivot bolts |
| EEZYbotARM Mk2 | Base:reach balanced around ~0.8–1.5×; parallel-plate arm structure; visible M4/M5 axles and locknuts |
| OmArm / clamshell robot-arm joints | Pitch joint = inner rounded boss + outer fork cheeks + bearing cap/bolt on both cheeks; dual-shear clevis |
| Worm-drive 3DOF arm paper (ASTESJ 2023) | Forked links straddling a shaft supported on both sides; spacers + bolts |
| Lynxmotion / V-style grippers | Wrist flange, two shaped jaws on pivot pins, visible linkage, rubber pads |

## What changed

- **`lib/robotics/parts.ts` (rewritten):** mechanical builders for `plate` (extruded rounded plate with real
  through-holes / grid / slots), `disc` (toothed or round platter with center bore + bolt-circle hex bolts),
  `link` (central web with real lightening cutouts + rounded end boss + twin fork cheeks + cross-bolt), `strut`
  (vertical shoulder tower web), `bracket` (cut-sheet U/L/pan-tilt yokes with real holes, base bolts, ear pivots),
  `gripper` (wrist clevis fork + neck + bolted flange + molded body + side plates + two tapered extruded jaws on pivot
  bosses + central drive pedestal + two front linkage bars + rubber pads), `screw`, `standoff` (hex brass or round
  rubber foot), and legacy `camera` → neutral mechanical head plate. New primitives carry `ExtrudeGeometry` outlines,
  holes and slots (`extrudedPlate` in `xy`/`xz`/`yz` planes). Servo body/horn builders removed.
- **Joint modules:** `buildClevisJointModule` (dark anodized drum, steel bearing rings, bearing caps on both outer
  cheek faces, washer + hex axle bolt + 4 cap bolts per side) and `buildSlewingRing` (for vertical joints without
  authored disc hardware). `app/robot-viewport.tsx` adds a clevis module at every non-vertical joint and a slewing
  ring only when adjacent links lack `disc` parts; `servoModels` prop and studio servo-model mapping removed.
- **`app/robot-parts-three.ts`:** `extrudedPlate` geometry via `THREE.Shape` + holes/slots + beveled
  `ExtrudeGeometry`; tuned mechanical palette (brushed aluminum, darker anodized grades, steel, brass, molded dark
  plastic, rubber); legacy material ids mapped to neutral structural specs (no electronics colors/emissives).
- **Fixtures/proportions (`lib/robotics/fixtures.ts`):** layered bases (pan-tilt 0.14 m, arm 0.20×0.16 m),
  toothed platters, static bearing rings, shoulder strut, 0.15 m upper arm / 0.115 m forearm, pan-tilt yoke + head
  plate (no camera), 4-DOF wrist clevis + linkage gripper. Joint ids, axes, limits, home angles and actuator bindings
  unchanged. Kinematics test expected positions updated for the new origins.
- **Schema:** added `disc`/`strut` part kinds; `plate.holes` adds `"slot"`; limits raised to 12 parts/link and 60
  total (layered base uses 11 parts); `MECHANICAL_PART_MATERIALS` / `MECHANICAL_PART_KINDS` exported. Legacy
  `camera`, `servoHardware` and electronics materials remain accepted for saved projects.
- **AI generation (`lib/robotics/generation.ts`):** prompt rewritten to a mechanical-only catalog with layered-base,
  turret and pan-tilt recipes; provider schema adds `teeth`, removes camera fields and `servoHardware`;
  `generatedRobotVisualIssues` rejects missing parts, legacy part kinds (`camera`) and legacy/electronic material ids
  in generated candidates; `joints ≤ distinct servos` rule and repair loop unchanged.
- **Fixtures on disk:** `work/robotics-verification/fixtures/{pan-tilt-live,pan-tilt-unwired,arm-3dof-live,arm-4dof-gripper-live}.aics`
  regenerated with the new mechanical models.

## Visual review (preview browser, dev server restarted on fresh bundle)

| Scenario | Observed | Screenshot | Result |
|---|---|---|---|
| Before (v1 visual overhaul) | Single flat beam links, floating blue SG90 boxes, painted black dot "holes", thin base, stick-finger gripper | `visual-overhaul/arm-4dof-gripper-fixture.png`, `visual-overhaul/pan-tilt-final-tuned.png` | baseline (superseded) |
| 4-DOF arm + gripper fixture, running | Layered blue/gray base on 4 rubber feet + brass standoffs, toothed aluminum turntable on static ring, vertical shoulder strut with cutouts, clevis upper arm/forearm with real through-holes and beveled edges, dark bearing caps + hex bolts at shoulder/elbow/wrist, wrist clevis + flange + dark body + two machined jaws + front linkage bars + rubber pads; 4 joints `Moving · bound`, angles 0/0/90/0, no electronics; grounded shadow on studio deck | `mechanical-redesign/arm-4dof-fixture-running.png`, `arm-4dof-fixture-closeup.png` | PASS |
| 3-DOF arm fixture, running | Same layered base/turntable/strut/clevis links, open rounded forearm boss at the tool end, caps visible at shoulder + elbow, 3 joints active 0/0/90 | `mechanical-redesign/arm-3dof-fixture-running.png`, `arm-3dof-fixture-closeup.png` | PASS |
| Pan-tilt fixture, running | Layered compact base, toothed platter, pan-tilt bracket with base bolts, tilted mechanical head block between fork ears with dark bearing cap + hex axle bolt + 4 cap bolts, no camera/lens; yaw 150° / tilt −60° active, motion visually articulated | `mechanical-redesign/pan-tilt-fixture-running.png`, `pan-tilt-fixture-closeup.png` | PASS |

Acceptance checklist: silhouette reads as a mechanical desktop arm; zero electronics rendered; every pitch joint
shows fork → dark drum/boss → bearing caps → hex bolts; links/plates/discs have real extruded holes with bevel
highlights; base is layered and grounded; gripper has flange/body/pivoting jaws/linkage/rubber pads; pan-tilt is a
mechanical mounting head; proportions balanced (0.20 m base, 0.15 m + 0.115 m arm); kinematics/bindings unchanged;
no runtime rendering errors from the new geometry during the walkthrough.

## Issues found & fixed during R2

1. **Stale dev bundle after hot edits** (old `buildServoBody`/`createServoBodyGroup` imports kept failing in the
   running Next dev process) → restarted the dev server; fresh bundle compiled and rendered the mechanical kit with
   no runtime errors.
2. **Aluminum read too white/washed out** on platter/arm under studio lighting → darkened brushed aluminum
   (`#aeb7c2` → `#96a1ae`), raised roughness slightly, darkened anodized grades and plastic, trimmed environment
   intensity/key light; re-reviewed close-ups.
3. **Short links could run out of room for web cutouts** → hole placement clamps/spacing logic skips cutouts when the
   web span is too short (covered by `parts.test.ts`); medium/long links get 1–3 real through-holes.
4. **Gripper linkage needed a physical plane in front of the jaws** → added pivot bosses bridging jaw plates to the
   front linkage bars + central pedestal/hub pin so nothing floats.

## Live Gemini calibration (R3)

Real provider runs (Gemini `gemini-3.5-flash-lite`, via the studio AI assistant for P1/P3 and the same
`generateRoboticsProject` stage for the P2 robotics re-run). Every generated model used mechanical `parts` only — no
camera, servo, PCB, LED or wire parts.

| Prompt | Live outcome | Observed | Screenshot | Result |
|---|---|---|---|---|
| **P1** "Create a new 2-DOF pan-tilt camera mount with two servos controlled by a potentiometer." | Full UI generation | Circuit `2-DOF Pan-Tilt Servo Controller` (Uno + pot + 2 servos); robot `2-DOF Pan-Tilt Camera Mount` (3 links / 2 joints): layered base (4 feet + 4 standoffs + 2 deck plates + bearing disc), toothed-stage disc + pan-tilt bracket, head block + face plate. Run → both joints `Moving · bound` at 90°/90°; mechanical mount rendered with dark bearing cap, no camera/lens | `mechanical-redesign/ai-p1-pan-tilt-live.png` | PASS |
| **P2** "Create a new 3-DOF robot arm with three servos and a push button." | UI circuit OK; UI robotics stage degraded on provider HTTP 503; live robotics stage re-run succeeded | UI: circuit `3-DOF Robot Arm with Push Button` (6 components) valid with expected "circuit is ready, but the 3D robot model could not be generated" warning (transient 503 across the stage's retries — graceful degradation). Re-running `generateRoboticsProject` on that project initially exposed a sparse floating model (see issue 2); after fixes it succeeded with repairs=2, robot `3-DOF Robot Arm` (4 links / 3 joints; full layered 11-part base, turret disc + strut, 0.15 m upper arm, 0.115 m forearm), zero assembly issues. Imported via `live-p2.aics`, Run → all 3 joints active 0°/0°/90°, arm fully connected | `mechanical-redesign/ai-p2-3dof-arm-live.png` | PASS after fix |
| **P3 (3 servos)** "Create a new robot arm with 3 servos and a gripper controlled by a potentiometer." | Full UI circuit + live robotics stage | First UI run: `Robot Arm Control` → `3-DOF Robot Arm with Gripper` (4 links / 3 joints, gripper fixed at z=0.115 on the forearm link, **no extra joint**). A later UI run (after assembly validation tightened) produced circuit `Servo Robot Arm with Potentiometer Control`; its UI robotics call hit a provider 503, and the repaired live stage on that project returned `3-DOF Arm with Gripper` (full 11-part base, turret disc + strut, 2 links + fixed gripper; zero assembly issues). Run → waist/shoulder/elbow active 0°/0°/90°; gripper opens horizontally on the tool end | `mechanical-redesign/ai-p3-3servo-arm-gripper-live.png` | PASS (after issues 6–7) |
| **P3 (4 servos)** "Create a new robot arm with 4 servos and a gripper controlled by a potentiometer." | Full UI generation | Circuit `Robot Arm with 4 Servos and Gripper` (9 components); robot `4-DOF Arm with Gripper` (5 links / 4 joints incl. wrist at z=0.115 bound to `servo4`; base/turret/links/gripper parts identical to archetype structure); Run → all 4 joints `Moving · bound` at 0°/0°/90°/0° | `mechanical-redesign/ai-p3-4servo-arm-gripper-live.png` | PASS |

## Live issues found & fixed

1. **Robotics stage provider HTTP 503 on P2** — transient provider overload; the stage retried and the route
   degraded gracefully to a circuit-only result with the documented warning. A later live call succeeded with the
   same key.
2. **P2 first live robotics attempt hit `MAX_TOKENS` (11,982 tokens), then the retry returned a sparse, floating
   robot** (one standoff + one plate centered at z=0, turret disc only, no shoulder strut → upper arm floated 7 cm
   above the turntable). Fixes:
   - lowered `MAX_ROBOTICS_OUTPUT_TOKENS` 12,000 → 6,000 (far above the ~1–2k needed for a full robot) so looping
     responses fail over faster;
   - added deterministic **assembly validation** (`generatedRobotAssemblyIssues` in `generation.ts`): the root link
     must rest on z=0, and every joint origin must lie within (tolerance 0.012 m) the geometry bounds of both its
     parent link and its child link; sparse/floating models are now rejected with actionable repair messages
     (`Joint "shoulder" ... not supported by parent link "turret" ... add the missing connecting parts ...`);
   - strengthened the prompt (`Copy the matching reference archetype COMPLETELY ... never return a sparse link or
     omit origins`) and the repair instruction.
   Re-run on the same P2 project produced a complete connected 3-DOF arm with zero assembly issues (see screenshot).
3. **Repair attempt used `thickness` on a `plate`** (AI meant the z of `size`) → strict unknown-field validation
   reported it and the next repair fixed it (repairs=2 logged).
4. **AI omitted optional `material` on wide/short standoffs used as feet**, which defaulted to brass hex spacers →
   `buildStandoff` now infers rubber round feet for standoffs with radius ≥ 6 mm and length ≤ 6 mm when `material` is
   omitted (explicit material still wins; covered by `parts.test.ts`).
5. **AI omitted optional `teeth`/`material` on discs** → defaults render smooth aluminum platters/rings instead of
   toothed/anodized ones; still mechanically valid and acceptable for generated models (archetype fixtures keep the
   full detail).
6. **Assembly repairs still failed after 2 attempts on a 3-servo run** (base lacked standoffs/ring; remaining issues
   were grounding + waist support). Added explicit copyable BASE / TURRET / PAN-TILT recipes with concrete origins and
   part lists to the system prompt, raised `MAX_ROBOTICS_REPAIRS` to 3, and re-ran live: the robotics stage on the
   generated project then produced a complete connected `3-DOF Arm with Gripper` (4 links / 3 joints, gripper fixed on
   the forearm) with zero assembly issues. Remaining live failures observed during this window were upstream provider
   HTTP 503s (handled by retries + graceful warning), not validation errors.
7. **Gripper jaws opened vertically once the forearm pitched horizontal** (user review of the screenshot): jaws were
   separated along link-local X, which elbow/wrist pitch rotates into world Z when the forearm reaches forward. Rotated
   the gripper tool head 90° about the tool axis: the body is wide along Y and the two jaws + linkage bars lie in the
   YZ plane, so the jaws separate along local Y — the pitch axis — and stay horizontal (side to side) at every arm
   pose while the wrist clevis fork stays aligned with the parent boss. `parts.test.ts` now asserts the jaws live in
   the YZ plane and the pads sit on opposite Y faces; fixture and live screenshots were re-captured
   (`arm-4dof-fixture-*`, `ai-p3-*`).

## Follow-up — live potentiometer controls (2026-12-29)

Project: `work/robotics-verification/mechanical-redesign/live-p3-3servo.aics` (Uno + `pot1` "Control Pot" + 3 servos,
3-DOF arm with fixed gripper; sketch maps A0 0..1023 → all three servos). Verified in the preview browser:

| Check | Observed |
|---|---|
| 3D Robot Inputs overlay | Panel shows `Inputs · 1 pot`, `Control Pot`, `50%`, and a native horizontal range slider (`type=range`, teal fill + round thumb) replacing the earlier rotary knob |
| 3D slider drag + auto-run | Pointer drag on the range input 50 → 88 during the gesture; readout updated live; simulation auto-started from idle (`Build ready ✓` → running); robot joints moved live (0/0/90 → 68/68/158°); `.robot-viewport canvas` identity unchanged during drag + commit (no 3D scene rebuild) |
| Undo granularity | Wheel burst 88 → 90 committed as one Undo step (Undo → 88); double-click reset 50 → Undo restored 88; Escape mid-drag (70%) reverted to 88% and did not commit; one drag gesture = one history entry |
| Wheel / keyboard | Wheel ±1% (Shift ±5%) with debounced single commit; real ArrowLeft on the focused native slider moved 88 → 87 and committed; Page/Home/End work natively |
| Schematic dial | Invisible `PotentiometerKnob` drag surface over the pot symbol; drag 54 → 74%, `%` badge visible while dragging (opacity 1), component position unchanged (no component drag), dial updated, simulation angles followed; wheel 74 → 76 then one Undo → 74; pointerdown selects the pot |
| Persistence | Reload restored the saved pot value into both the project and the 3D Inputs slider |
| Unit/source tests | `lib/circuit/potentiometer.test.ts` (clamp/step/drag/angle/withPotValue/withPotOverrides reference preservation), `lib/simulator/multi-board.test.ts` (`updateLiveProject` feeds live pot values without resetting the sketch), `tests/studio-components.test.mjs` source checks (range slider markup/live fast path/snapshot suppression + schematic dial); `tsc`, lint and full `npm test` green |

### Drag lag fix (same date)

Cause: every slider input previously called `previewPotValue` → `setProject`, causing per-event Studio re-renders,
a synchronous `localStorage.setItem(JSON.stringify(project))`, `setCircuitProject` + `simulator.attachProject`,
redundant wire-routing worker requests, and stacked snapshot renders while the robot moved.

Fix implemented:
- Preview only updates refs (`livePotOverridesRef`, `liveCircuitProjectRef`) and calls
  `MultiBoardSimulator.updateLiveProject(circuit)` (new lightweight method; updates MultiBoard + runtime solver
  project without device reconfigure, reset, or commit). The solver rAF loop reads `liveCircuitProjectRef.current`
  and no longer restarts on every commit. Studio project state/history/save/wire routing only update once on release.
- While a pot gesture is active in the 3D view, `simulator.subscribe` skips `setSnapshot` renders except status
  transitions (auto-run still starts immediately); `useRobotPose` resolves joint commands from
  `simulator.getSnapshot()` in its existing rAF loop so the arm animates at 60 fps with zero Studio renders during
  the drag. The latest snapshot flushes on release/cancel.
- Slider and schematic dial keep a local `displayValue`; the dial updates `--symbol-pot-value` imperatively during
  drag. Wire-routing worker requests are skipped when the request signature is unchanged (property-only commits).

Verified during a held synthetic drag while simulation ran: `project` object identity unchanged and committed pot
value stayed at the pre-drag value until pointer-up; `storageWrites = 0` and `workerPosts = 0` during the drag;
snapshot UI time stayed frozen (no Studio snapshot renders) while simulator time advanced and servos/angles followed
the live pot value (e.g. 30% → servo 54°/robot 54,-36,-36 while slider read 30% and project still showed 80);
after pointer-up exactly one storage write, one committed value, zero worker posts (wire geometry unchanged), and
live auto-run from idle started the sim and moved the robot while the pointer was still down. Undo, Escape cancel,
double-click reset, wheel burst, real ArrowLeft on the focused slider, persistence and schematic dial drag
(dial CSS var + badge + servo angles live, project unchanged until release) all still pass. The preview browser
throttles rAF when its window is not foregrounded, so structural counters (state identity, storage/worker calls,
snapshot UI freeze) are the primary evidence rather than raw frame timings.

## Verification

- `lib/robotics/{schema,kinematics,parts,generation,bridge,project-integration}.test.ts` pass (incl. rewritten
  `parts.test.ts`: extruded holes, discs/teeth/bolt circles, clevis link fork geometry, strut, brackets, gripper
  linkage/pads, legacy camera head, joint module constants/caps/bolts, fixture joint-chain checks, inferred rubber
  feet; generation tests for mechanical-only prompt/schema, legacy camera/material rejection, and assembly
  validation of sparse/floating models).
- `app/api/ai/generate/route.test.ts`: 246/246 pass.
- `npm run lint`: clean; `npx tsc --noEmit`: clean; full `npm test`: Next production build OK, **806/806 tests
  passing** (0 failures).

### Follow-up — schematic servo horns now follow live pot changes

Found during review: 2D schematic servo horns did not move when dragging the potentiometer for generic `servo`
components. `studio.tsx` computed `servoCommandActive = Boolean(servoState && electricalState?.powered)`, but a plain
`servo` has no `snapshot.componentStates` entry from the solver (unlike `sg90-servo`/`mg996r-servo`), so the command
was always considered inactive while the 3D robot (which uses `resolveJointCommands`'s "only `powered: false` is
unpowered" rule) moved correctly. Fixed to mirror the bridge: `electricalState?.powered !== false`.

Verified in the schematic with simulation running: servo horn CSS vars moved live during a held pot-dial drag
(41deg → 17deg → 14deg as pot preview went 73%→58%) while the committed project pot value stayed 73% until release,
then committed to 58% (robot joint angles and horns both at the 58% pose). Source assertion added to
`tests/studio-components.test.mjs`.

### Default gripper end effector

Rule: arm-like robot models (with a pitch joint) include a `gripper` by default even when the prompt does not mention
one — fixed on the last arm link when no spare servo exists, or as a wrist-joint child link when a spare servo exists.
Prompt/catalog updated (`DEFAULT GRIPPER` rule + gripper catalog note); `gripperExpectationForPrompt` +
`generatedRobotEndEffectorIssues` in `generation.ts` enforce it through the repair loop; explicit "no gripper / without
claw / instead of a gripper" prompts forbid grippers; pan-tilt/gimbal/camera-mount and alternate-tool prompts are
exempt unless they explicitly mention a gripper. `ARM_3DOF` fixture + `arm-3dof-live.aics` now carry a fixed gripper
on the forearm at `[0,0,0.115]`.

Live re-test with the same prompt as the previous three-pot test ("Create a new 3-DOF robot arm with 3 servos, with one
potentiometer controlling each servo."):
- Circuit `3-DOF Robot Arm with Servos and Potentiometers` (8 components: Uno, 3 potentiometers on A0–A2, 3 servos on
  D9–D11, ground; one pot per servo, simulation validated).
- Robot `3-DOF Robot Arm` (4 links / 3 joints, each joint bound to one servo): `forearm: link, gripper` with gripper
  `{ fingerLength: 0.055, origin: [0, 0, 0.115] }` — fixed on the forearm because there is no 4th servo; mechanical
  parts only.
- 3D Robot view showed the gripper at the tool end and the Inputs panel listed `Base Pot`, `Shoulder Pot`,
  `Elbow Pot` sliders (all 50%, simulation running, joints at 0/0/90°).
- Unit coverage in `generation.test.ts` ("robot arms include a gripper by default unless the prompt asks otherwise"):
  arm prompt requires gripper, bare 3-DOF arm gets the repair issue, fixed-gripper `ARM_3DOF` and `ARM_4DOF_GRIPPER`
  pass, pan-tilt prompt is exempt, explicit no-gripper prompt is `forbid` and flags an existing gripper.
- Live Gemini runs: P1, P3 (3-servo and 4-servo) through the studio UI; P2 circuit through the UI and robotics stage
  through the same live `generateRoboticsProject` module after the provider 503 (script: `work/live-robotics-gen.ts`,
  project/robot artifacts: `work/p2-project.json`, `work/p2-robot.json`, `work/robotics-verification/mechanical-redesign/live-p2.aics`).

**Verdict: PASS (fixtures + live Gemini P1–P3 + unit/integration + build)** — the 3D robots now read as assembled
mechanical hobby arms rather than blockouts, with no electronics visible anywhere in 3D, and live generated models
are validated to be grounded and mechanically connected.
