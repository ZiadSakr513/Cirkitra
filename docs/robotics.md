# Cirkitra Robotics — Architecture & Verification Notes

## Current status

Phases 0-8 are implemented and verified: clean baseline, MuJoCo browser proof, robot data model + MJCF compiler, the 3D Robot tab, live MuJoCo physics, circuit/firmware-coupled robot control with live potentiometers, AI robot generation with deterministic validation + headless MuJoCo probing, live prompt QA/hardening, engineering inspector + exports/URDF import + deterministic headless runner, and electrical-mechanical realism (voltage-dependent servos, supply droop, brownout, stall/over-current warnings, live charts, and AS5600 closed-loop joint feedback). Gate 8 review is next.

- Working branch: `feat/mujoco-robotics` (created from GitHub `main` at `d17105b`)
- Baseline date: 2026-12-31
- Runtime used for verification: Node `v24.15.0`, npm `11.12.1`
- Next.js: `16.4.0`

The full phase plan is kept outside the repository at
`C:\Users\ziada\.opencode\plan\cirkitra-mujoco-robotics-master-plan.md`.

## Locked direction

- **MuJoCo** (`@mujoco/mujoco`, official WebAssembly build) is the only 3D physics/motion engine.
- **Three.js** is only the renderer; it receives body/joint state from MuJoCo.
- Our own robot schema is compiled deterministically to MJCF. URDF is an export/import profile, not the internal model.
- Physics runs in a browser Web Worker. No server-side physics for the MVP.
- 3D robots are purely mechanical; servos/PCBs/LEDs/wiring stay in the schematic and circuit simulator.
- Work proceeds phase by phase. Every phase must pass its automated checks, real-browser inspection, and gate review before the next phase starts.

## Phase 0 — Clean baseline

### Security cleanup before running the build

GitHub `main` at `d17105b` contained injected obfuscated code in `init` and `postcss.config.mjs`. Running `npm run dev`/`npm run build` would execute it via `node init` and PostCSS. This was removed before running any project build:

- deleted the obfuscated `init` file and removed `node init &&` from npm scripts;
- replaced `postcss.config.mjs` with the clean Tailwind PostCSS config;
- restored the `.env*` ignore rule in `.gitignore` (keeping `!.env.example`).

A repository-wide search found no remaining copies of the injected payload markers.

### Baseline verification

| Check | Command | Result |
|---|---|---|
| TypeScript | `npx tsc --noEmit --incremental false` | Pass |
| Lint | `npm run lint` | Pass |
| Production build | `npm run build` | Pass (after the Next.js upgrade reminder retry) |
| Full test suite | `npm test` | Pass — **714 tests, 0 failures** |

### Known baseline advisory

Next.js `16.4.0` reports a known security vulnerability through the CLI agent-upgrade reminder. The build completes after retry, but the recommended upgrade is still pending user approval (the previous work on the backup branch used `16.5.3`).

## Verification protocol

Before claiming any phase is ready:

1. Run type-check, lint, targeted tests, full test suite, and production build.
2. Run headless MuJoCo compile/step checks where applicable.
3. Exercise the real app in a browser and inspect the UI, console, network, performance, and cleanup.
4. For AI changes, run real prompts through the live endpoint and app, inspect circuit/sketch/robot/physics/UI, test edge cases, fix failures, add regression tests, and record before/after evidence.
5. Review screenshots and report test evidence plus any remaining limitations at the gate.

## Phase 1 — MuJoCo browser proof

### Packages and Next.js / Turbopack integration

- `@mujoco/mujoco` `4.2.0` (official Apache-2.0 WebAssembly bindings), single-threaded build.
- `three` `0.188.x` for rendering only.
- **Turbopack finding:** `@mujoco/mujoco/mujoco.js` contains `await import("module")` and `require("fs" | "path" | "url" | "crypto")` inside dead Node-only Emscripten branches. Turbopack tries to resolve them for browser bundles and fails with `Can't resolve 'module'`.
- **Fix:** `next.config.ts` maps `module`, `fs`, `path`, `url`, and `crypto` to `lib/empty-browser-module.ts` for the `browser` condition only (`turbopack.resolveAlias`). Server code is unaffected.
- The loader resolves `mujoco.wasm` with `new URL("mujoco.wasm", import.meta.url)`. Under Next 16.4 / Turbopack the WASM asset is emitted to `.next/static/media/mujoco.*.wasm`; no manual copy to `public/` is needed.
- Single-threaded WASM runs in a module Web Worker without cross-origin isolation headers, so no COOP/COEP changes are required.

### Lab implementation (dev only)

Route `/lab/mujoco` (`app/lab/mujoco/`) returns `notFound()` in production and is not linked from the product UI.

- `lib/robotics/lab-spike.ts`: two-link MJCF arm (shoulder + elbow hinge joints, ground plane, ground-contact collision filter, two torque-limited motor actuators) and a pure PD servo controller (`torque = clamp(kp * (target - q) - kd * qdot, ±limit)`).
- `app/lab/mujoco/physics.worker.ts`: loads MuJoCo, compiles the MJCF, steps at a fixed `0.001 s` timestep, publishes body poses + joint telemetry at ~60 Hz, and handles target/gravity/reset/shutdown messages. MuJoCo handles (`model`, `data`) are explicitly deleted on shutdown.
- `app/lab/mujoco/mujoco-lab.tsx`: Three.js scene (PBR materials, orbit controls, shadows), target/torque sliders, gravity toggle, reset, live telemetry. Three.js only consumes MuJoCo body poses from the worker.
- Headless test `lib/robotics/lab-spike.test.ts`: 5 tests covering compile/model shape, unpowered fall + reset, strong-vs-weak torque behavior, gravity toggle + determinism, and torque clamping.

### Browser and performance verification (2026-12-31, Chromium)

WASM asset size: `6,143,410` bytes (~5.9 MiB).

| Check | Observed |
|---|---|
| First load + compile (cold, dev) | WASM load ~416 ms, model compile ~69 ms |
| Reload (cached) | WASM load ~109 ms, compile ~5.6–7.2 ms |
| Physics rate | ~974–1010 steps/s at 1 ms step |
| Worker step cost | ~0.025–0.075 ms average per step |
| Render loop | 60.7 fps measured via `requestAnimationFrame` over 1 s |
| Powered hold (targets 35°/65°, 2.5 N·m, gravity on) | settles at 37.05° / 65.77°, 0 contacts, torques -1.07 / -0.40 N·m |
| Unpowered (torque limit 0, gravity on) | falls to 70.28° / 74.93° with 1 ground contact |
| Gravity off + torque 0 + Reset pose | holds home 15° / 20°, 0 contacts |
| Gravity re-enabled after reset | falls again to 79.84° / 51.47° with 1 contact |
| Target change to 20° (gravity on) | settles shoulder 21.57°, elbow 65.79°, 0 contacts |
| Navigate away → back to lab | worker recreated cleanly; ready; no console errors |

Screenshots reviewed and copied to `work/robotics-verification/phase1-mujoco-lab/` (gitignored).

### Phase 1 decisions

- Continue with the **single-threaded** WASM build; ~1000 steps/s with ~0.05 ms step cost is comfortably real-time for this scope. Revisit multithreading only if heavier robot models need it.
- Keep the Web Worker + fixed-step accumulator + message-based pose transport pattern for the product viewport.
- Remember for Phase 4+: production CSP will need `'wasm-unsafe-eval'` in `script-src` (the dev lab does not exercise production CSP), and `next.config.ts` browser aliases must remain in place.
- Lab files are a proof, not the product schema; Phase 2 replaces the hand-written MJCF with the real `RoboticsProject → MJCF` compiler.

### Phase 1 verification

| Check | Result |
|---|---|
| `npx tsc --noEmit --incremental false` | Pass |
| `npm run lint` | Pass |
| `npm run build` | Pass |
| `npm test` | Pass — **719 tests, 0 failures** (714 baseline + 5 lab tests) |
| Real browser `/lab/mujoco` | Pass (see table above) |

## Phase 2 — Robot data model + MuJoCo compiler

### Data model (`lib/robotics/schema.ts`)

- Optional `CircuitProject.robotics?: RoboticsProject` (validated by the circuit schema on parse/import/export).
- `schemaVersion: 1`, robot `name`, `links[]`, `joints[]`. Unknown fields, duplicate ids, bad references, cycles, multiple roots, and floating roots are rejected.
- Links: `id`, `name`, `parts[]` (1–16 per link, ≤ 80 total), optional physical overrides `massKg`, `centerOfMass`, `inertiaDiagonalKgM2`, `friction`.
- Mechanical parts (`parts[]`), all with optional `origin` (meters), `rotationDeg` (fixed-axis XYZ: `R = Rz·Ry·Rx`), and `material`:
  - `plate` — `size [x,y,z]`, optional `cornerRadius`, `holes` (`none|corners|grid|slot`).
  - `disc` — `radius`, optional `thickness`, `teeth`, `holes` (`none|boltCircle|center`).
  - `link` — extends +Z from 0 to `length`; optional `width` (Y), `thickness` (X), `lighteningHoles`.
  - `bracket` — `style` (`u|l|pan-tilt`), optional `width`, `height`, `depth`, `thickness`.
  - `gripper` — optional `fingerLength`, `width`, `opening`; wrist mount at z=0, jaws along ±Y.
  - `fastener` — `style` (`screw|standoff|foot`), optional `length`, `radius`.
- Joints: only `type: "revolute"` in v1; `parentLinkId`, `childLinkId`, `origin` in parent frame, `axis`, `limits { minDeg, maxDeg }`, `homeDeg` within limits, optional `damping`, `armature`, `frictionLoss`, and optional `actuator`.
- Actuator binding: `componentId`, `direction (±1)`, `offsetDeg`, optional `servoModel` (`sg90|mg996r|generic`), optional `maxTorqueNm` / `maxSpeedDegPerSec` overrides. Each circuit servo component id may bind only one joint.
- Grounding rule: single root link; its collision/visual AABB must touch z=0 within ±0.005 m. A grounded single-link robot with zero joints is valid.
- Fixed tooling (e.g. the 3-DOF fixed gripper) is authored as a part on the driven link rather than an extra joint, keeping joint count = driven servo count.

### Presets (`materials.ts`, `servos.ts`, `parts.ts`)

| Material | Density kg/m³ | Friction |
|---|---:|---:|
| aluminum | 2700 | 0.60 |
| plastic | 1150 | 0.40 |
| acrylic | 1190 | 0.45 |
| brass | 8500 | 0.35 |
| steel | 7850 | 0.50 |
| rubber | 1100 | 0.95 |

| Servo | Nominal torque | No-load speed | Voltage | No-load / holding / stall current |
|---|---:|---:|---|---|
| `sg90` | 0.18 N·m | 500°/s | 4.8–6.0 V | 0.06 / 0.04 / 0.65 A |
| `mg996r` | 0.92 N·m | 360°/s | 4.8–6.6 V | 0.10 / 0.08 / 2.50 A |
| `generic` | 1.50 N·m | 360°/s | 4.5–6.0 V | 0.08 / 0.06 / 1.50 A |

- Defaults live in `PART_DEFAULTS`/`resolveGripperDimensions`; materials/servo values are nominal editable starting specs (electrical fields are reserved for Phase 8).
- Mass/inertia are derived analytically from material density and each part's collision primitives (box/cylinder formulas, rotated into the link frame, combined with the parallel-axis theorem).
- Holes, teeth, and visual details are not subtracted from mass/inertia or collision geometry — colliders are conservative outer shapes.
- Overrides: `massKg` scales derived inertia; `centerOfMass` shifts inertia to the new reference point; `inertiaDiagonalKgM2` replaces inertia about the final COM with a diagonal tensor; `friction` replaces mass-weighted material friction.

### MJCF compiler (`compiler.ts`)

- `compileRobotToMjcf(robot, options?)` validates, computes physical summaries, and emits deterministic XML (identical input → identical output).
- Defaults: timestep `0.001 s`, gravity `-9.81`, `integrator="implicitfast"`, `angle="degree"`, `inertiafromgeom="false"`, damping `0.02`, armature `0.005`, friction loss `0.005`.
- Stable names: bodies `link_<id>`, joints `joint_<id>`, actuators `motor_<id>`, collision geoms `geom_<link>_<partIndex>_<shapeIndex>`, floor `floor`.
- Explicit `<inertial pos=... mass=... fullinertia=.../>` per body; collision bits: robot `contype=2, conaffinity=1`, floor `contype=1, conaffinity=2` (robot collides with environment/floor, not itself).
- Motors: `<motor ... ctrllimited="true" ctrlrange="-maxTorque maxTorque"/>`; default servo model `generic` when omitted.
- Keyframe `home` stores `qpos` in radians (verified against MuJoCo: `model.key_qpos` and `mj_resetDataKeyframe` match `metadata.homeQposRad`).
- Returned metadata (`RobotCompilationMetadata`) gives body link ids/names/masses/inertia/friction/geoms, joint qpos/dof indices, normalized axes, limits, home radians, actuator index/range/effective servo spec, floor/keyframe names, total mass, and physical summary. Indices match MuJoCo addresses after compilation (tested).
- No fixed joint type yet; revolute joints with optional actuator, zero-joint static robots supported (no `<actuator>`/`<keyframe>` emitted).

### Reference fixtures (`fixtures.ts`)

| Fixture | Links / joints | Servos | Total mass | Notes |
|---|---|---|---:|---|
| `PAN_TILT_2DOF` | base, yaw_stage, head / yaw, tilt | 2× SG90 | 1.066 kg | Layered acrylic base, aluminum bearing ring, toothed platter, pan-tilt yoke, aluminum head plates |
| `ARM_3DOF` | base, turret, upper_arm, forearm / waist, shoulder, elbow | SG90 + 2× MG996R | 1.470 kg | 0.2×0.16 m base, tower turret, 0.14 m + 0.12 m aluminum links, fixed gripper part at forearm end; home elbow 90° |
| `ARM_4DOF_GRIPPER` | base, turret, upper_arm, forearm, wrist / waist, shoulder, elbow, wrist | 2× SG90 + 2× MG996R | 1.402 kg | 0.13 m + 0.10 m links, wrist-driven gripper, home elbow 90° |

- Actuator bindings use placeholder component ids (`servo_waist`, etc.) to be replaced by real circuit component ids in Phase 5/6. Center servo angles map to home: `jointDeg = offsetDeg + direction * servoDeg` (e.g. MG996R shoulder offset −90°).

### Project integration

- `lib/circuit/types.ts`: `CircuitProject.robotics?: RoboticsProject`.
- `lib/circuit/schema.ts`: validates `robotics` via `safeParseRoboticsProject`; failures surface as `$.robotics...` issues.
- Export/import (`.aics`/JSON), stored-project import, and legacy v0 migration preserve robotics. Removing circuit components keeps the robot attached for later binding checks.
- `lib/robotics/project-integration.test.ts` covers round-trip, invalid device paths, stored identity override, legacy migration, and component removal.

### Phase 2 verification

| Check | Result |
|---|---|
| `npx tsc --noEmit --incremental false` | Pass |
| `npm run lint` | Pass |
| `npm run build` | Pass |
| Full suite (`npm test`) | Pass — **749 tests, 0 failures** (719 prior + 30 new) |
| Headless MuJoCo compile/step | All 3 fixtures compile; metadata addresses/limits/inertia/keyframe verified; 0.8 s unpowered stepping finite, within limits, arm moves under gravity; +0.5 N·m shoulder torque moves shoulder positively; static robot steps cleanly |

New test files: `schema.test.ts` (9), `parts.test.ts` (8), `compiler.test.ts` (6), `project-integration.test.ts` (7).

## Phase 3 — Static 3D Robot tab

### Files

- `app/robot-parts-three.ts` — procedural Three.js geometry/materials for all part kinds + automatic joint hardware, shared geometry/material caches, `disposeRobotPartCaches()`.
- `app/robot-viewport.tsx` — lazy client-only viewport, static home-pose scene
- `app/studio.tsx` — `Schematic | 3D Robot` view switch, lazy `RobotViewport`, dev-only preview flag, debug hook.
- `app/globals.css` — view switch, viewport overlays, joint panel, responsive/container rules.
- `app/lab/robot/` — dev-only fixture gallery (404 in production) for all three fixtures.
- `app/lab/studio/` — dev-only Studio harness using the real `CircuitStudio` with a fixture robot (404 in production; bypasses auth, so `/api/ai/usage` returns expected 401 there).

### Viewport and scene

- Robot world is +Z up (no root rotation); `camera.up = (0,0,1)`, `OrbitControls` with damping, orbit/zoom/pan, Reset view, WebGL-unavailable fallback.
- Studio lighting: PMREM `RoomEnvironment`, hemisphere + key/fill/rim directional lights, PCF shadows, dark circular deck with rim and subtle grid.
- Lazy loaded via `next/dynamic` (`ssr: false`); no Three.js imports in the Studio bundle. Cleanup disposes renderer, controls, observer, shadow map, environment texture, and part caches.
- Static home pose is assembled as a joint-pivot hierarchy: each child link sits under a pivot at `joint.origin`, rotated about normalized `joint.axis` by `homeDeg`. No per-frame pose math or simulation runs in the viewport.
- **Pose parity check:** browser `getLinkWorldPoses()` matches MuJoCo `mj_resetDataKeyframe` body `xpos/xquat` for every link of all three fixtures (base/turret/upper_arm/forearm/wrist/yaw_stage/head; e.g. 3-DOF forearm `[0,0,0.272]`, quat `[0.7071,0,0.7071,0]`).
- Dev-only `window.__cirkitraRobotViewport.getLinkWorldPoses()` and `window.__cirkitraRobot.getViewportState()` hooks exist outside production.

### Procedural mechanical visuals

- Part materials: aluminum, plastic, acrylic, brass, steel, rubber (mechanical palette from `materials.ts`; no servos/PCBs/LEDs/wires in 3D).
- `plate`: extruded rounded rectangle with bevel and real through-holes (`corners`, `grid`, `slot`).
- `disc`: extruded ring with optional toothed gear rim and center/bolt-circle bores.
- `link`: pill-shaped extruded clevis beam along +Z with optional lightening holes; mapped into link frame so thickness is X, width Y, length Z.
- `bracket`: cut-sheet plates for `l`, `u`, and `pan-tilt` styles using rounded boxes.
- `gripper`: aluminum wrist flange/collar, molded palm, dark drive cover, two aluminum jaws with rubber grip pads and steel pivot pins.
- `fastener`: rubber feet, hex brass standoffs, steel screw shanks/heads.
- Automatic joint hardware at `joint.origin` on the parent link, aligned to `joint.axis`:
  - pitch/roll joints → dark bearing drum, steel rings, dark caps, hex axle bolts, four cap bolts per side (clevis style).
  - vertical joints → slewing ring + bolts only when neither adjacent link authors a `disc` (authored turntables/rings take precedence).

### Studio integration and overlays

- Center toolbar now shows a `Schematic | 3D Robot` `view-switch` tablist. `3D Robot` appears only when a valid `project.robotics` exists, or in dev when `NEXT_PUBLIC_ROBOTICS_DEV_PREVIEW=1` (falls back to `ARM_4DOF_GRIPPER` if the project has no robot).
- Robot view replaces schematic tools with “Static mechanical preview”, hides schematic zoom controls, and shows links/joints count.
- Overlays: robot name + caption “Static mechanical preview — joints at home pose”, Reset view button, interaction hint, and a collapsible Joints panel (default collapsed; explicit expand/collapse persisted in `localStorage` under `cirkitra.robot-joint-panel-collapsed.v1`). The hint + Joints panel share `.robot-bottom-overlay` flex row and cannot overlap; at container ≤620px the hint hides; at ≤540px view-switch buttons compact.
- Returning to Schematic restores components, wire routing, toolbar tools, zoom controls, and the code editor unchanged.

### Phase 3 browser verification (2026-12-31, Chromium)

| Check | Result |
|---|---|
| `/lab/robot` fixture gallery | All three fixtures render; status `ready`; no console errors |
| Home pose vs MuJoCo keyframe | Pan-tilt, 3-DOF, 4-DOF: every link pose matches within floating-point precision |
| Joint panel | 2/3/4 joints with home angles (e.g. Elbow 90.0°); expand/collapse works and persists |
| Studio view switch (`/lab/studio` dev harness) | Schematic → 3D Robot mounts viewport lazily; toolbar note/caption/joints correct; switch back restores schematic/editor/tools/zoom |
| Narrow center column (430px container test) | View switch stays visible; interaction hint hidden; joint panel fits (236px) |
| Console (`/lab/studio`) | Only expected `/api/ai/usage` 401 from bypassing auth in the dev harness; robot viewport has no errors |
| Visual bug found & fixed | Fixture rubber feet were placed outside base plates (x=±0.175 vs plate half-width 0.10); moved to `x/2−0.025`, `y/2−0.02`, then re-rendered and re-tested |

Screenshots reviewed and saved under `work/robotics-verification/phase3-static/` (gitignored): fixture gallery + Studio collapsed/expanded/narrow states.

### Phase 3 verification

| Check | Result |
|---|---|
| `npx tsc --noEmit --incremental false` | Pass |
| `npm run lint` | Pass |
| `npm run build` | Pass |
| `npm test` | Pass — **750 tests, 0 failures** (749 prior + 1 Studio static-preview source test) |

## Phase 4 — Live MuJoCo physics in 3D

### Files

- `lib/robotics/servo-controller.ts` + `.test.ts` — pure torque controller.
- `lib/robotics/simulation.ts` + `.test.ts` — `RobotPhysicsSession` wrapper around compiled MJCF, MuJoCo stepping, typed pose/joint buffers, model lifetime.
- `app/robot-physics-protocol.ts` — typed client/worker message contracts.
- `app/robot-physics.worker.ts` — module Web Worker owning MuJoCo WASM, model/data, fixed-step loop, telemetry.
- `app/robot-viewport.tsx` — live physics viewport replacing the static home-pose scene; flat link groups driven by MuJoCo world poses; physics panel, target sliders, live joint panel, model settings.
- `app/studio.tsx` — `commitRobotModel` passes edits through `commitProject` (one Undo step per edit).
- `app/lab/robot/robot-fixture-preview.tsx` — dev fixture gallery updated for live physics; edits persist per fixture for the session.
- `lib/security/headers.ts` + `.test.ts` — CSP now allows WebAssembly compilation via `'wasm-unsafe-eval'`.
- `app/globals.css` — physics panel, compact controls, responsive overlay rules.
- `lib/robotics/math.ts` — degree/radian conversions.

### Servo controller and physics session

- `servoControlTorque(input)` is pure and unit-tested: disabled, zero-torque, and non-finite inputs return exactly `0`; otherwise `raw = kp·(target − angle) − kd·velocity`, with extra damping opposing motion above the servo's no-load speed (so gravity lowering is braked), clamped to `±maxTorqueNm`. Defaults: `kp = 30 N·m/rad`, `kd = 1.2 N·m·s/rad`, `speedDamping = 24`.
- `RobotPhysicsSession(runtime, robot, { servoPower, targets })` compiles the robot through `compileRobotToMjcf`, loads `MjModel`/`MjData`, resolves body ids from metadata, and steps at the compiled `0.001 s` timestep. Each `step()` writes motor controls from the controller and calls `mj_step`.
- `reset()` uses the `home` keyframe when present and `mj_resetData` for jointless static robots; it zeroes controls/velocities, runs `mj_forward`, and resets targets to clamped home angles.
- Buffers: `writeBodyPoseBuffer` writes `[x, y, z, qw, qx, qy, qz]` per body; `writeJointStateBuffer` writes `[angleRad, targetRad, torqueNm, enabled]` per joint. Targets are clamped to joint limits; passive joints get no actuator metadata and zero torque; `setServoPower(false)` forces zero torque; disposal is idempotent and guards later calls.

### Worker, rendering, and lifecycle

- The worker lazily loads `@mujoco/mujoco` once, compiles the validated robot project in the worker, runs a `setTimeout(4 ms)` accumulator loop with fixed `0.001 s` steps (max 50 ms catch-up / 100 steps per tick), and publishes state every ~16 ms. Pose and joint buffers are `Float64Array` instances transferred to the main thread.
- Worker messages: `init`, `setTargets`, `setRunning`, `setServoPower`, `reset`, `shutdown`. `shutdown` disposes the session (deletes `data` and `model` handles) and stops the loop.
- The viewport creates flat link groups (`link-<id>`) from the procedural part factory and applies MuJoCo world position/quaternion directly in the worker message handler. Three.js is renderer-only: no custom FK, no scene rebuild during normal motion, and React state updates are throttled to ~10 Hz (`TELEMETRY_INTERVAL_MS = 100`) with immediate updates on run/power status changes.
- Switching tabs (or changing the robot model) unmounts the viewport: it posts `shutdown`, nulls worker handlers, terminates the worker, disposes renderer/controls/shadow/environment/part caches, and removes the dev debug hooks. When the document becomes hidden the worker is paused and resumes only if the user had left physics running.
- Model edits recompile in a fresh worker, show `loading`, clear old telemetry/targets, and reset pose and targets to home. Editing to the same displayed value does not commit or recompile.
- Production CSP now includes `'wasm-unsafe-eval'` in `script-src` so the MuJoCo WASM module works in the production bundle; `'unsafe-eval'` remains development-only.

### UI controls

- `Physics` panel (persisted collapse key `cirkitra.robot-physics-panel-collapsed.v1`): Play/Pause, Reset pose, Servos toggle, one target slider per actuated joint bounded by its joint limits, and a `Model settings` disclosure.
- Joints panel (persisted collapse key unchanged): live physics angle, target, torque, and per-joint status (`→ target · torque`, `Servo power off`, or `Passive joint`).
- Model settings: link mass (kg) and servo max torque (N·m) with validation (`0.0001–50 kg`, `0.0001–100 N·m`); each committed change is one Undo step and triggers recompilation + physics reset. `onModelCommit` comes from Studio via `commitRobotModel`.
- Compact overlay CSS keeps all 4-DOF sliders visible without scrollbars at Studio sizes; panel content scrolls vertically only when settings are expanded in short viewports; expanded joint summary hides below a 400px container and collapsed headers ellipsis safely.

### Phase 4 browser verification (2026-12-31, Chromium, RTX 3050, 851×670 window)

| Scenario | Observed |
|---|---|
| Fixture gallery live render | Pan-tilt 2-DOF, 3-DOF Arm, 4-DOF Arm + Gripper all reach `ready`, running ~960–1024 steps/s, 0 contacts at home; 4-DOF panel fits with no scroll overflow |
| Rated servo hold | 3-DOF home hold: waist 0.00°, shoulder 0.31°, elbow 90.31°, torques −0.161 / −0.160 N·m, 0 contacts |
| Target motion | Lab shoulder 0→40°: 40.59°, −0.309 N·m. Production Studio 4-DOF shoulder 0→30°: 30.50°, −0.260 N·m. Headless elbow 90→20°: 409°/s peak (rated 360°/s), settles ~275 ms at 21.0° |
| Low torque sag | Settings edit shoulder 0.92→0.04 N·m: worker recreated, targets/pose reset, arm sagged to shoulder 70.27°, 4 contacts, torque clamped −0.040 N·m; headless weak arm sags shoulder 72.5°, elbow 132.4° |
| Torque off / on | Power off at targets 35°/70°: dropped to 67.81° / 102.55°, 4 contacts, torques 0; power on returned to 35.57° / 90.25°, 0 contacts |
| Pause / Play | Paused simTime 14.562 unchanged after 800 ms (steps 0); Play resumed ~984 steps/s. Production 18.622 unchanged after 700 ms (steps 0); Play resumed |
| Reset pose | Returns home (0.31° / 90.31°), targets/sliders 0° / 0° / 90°; sim time restarts |
| Tab hidden | Visibility hidden: worker paused, sim froze at 8.097, `running=false`; visible: resumed to 8.946 at 1000 steps/s |
| Worker lifecycle | 5 lab fixture switches: 6 workers created, 5 terminated, 1 live; Studio 3 Schematic↔3D cycles: live workers 0 when Schematic, 1 when 3D, simTime resets on each remount, no stale messages; StrictMode dev double-mount cleans up its first worker |
| No-op edit | Focusing shoulder torque and pressing Enter without changing value leaves worker count at 6 (no recompile) |
| Layout | Studio 381×320 and 430px container: no overlaps between physics panel, joints panel, caption, Reset view; 4-DOF panel no overflow; summary hidden when expanded <400px, full at 430px |
| Performance (lab) | 60.3 fps dev at 851×573 CSS (1063×716 px); production 60.6–61.1 fps at same size |
| Performance (Studio) | Production: 60.2–61.0 fps across three 1 s windows, 971–995 steps/s (canvas 341×313 CSS); schematic 61.5 fps. Dev harness renders ~15 fps because the pre-existing Studio circuit rAF loop re-renders the whole Studio tree every 16 ms in dev mode (schematic view is equally affected); production build is 60 fps |
| Console / network | Lab: no console errors. Studio dev harness: only expected `/api/ai/usage` 401 from auth bypass. No robotics network requests beyond worker/WASM chunks |
| Production CSP | Temporary env-gated production exposure of the dev lab (reverted after check) confirmed MuJoCo WASM worker loads and steps under the production CSP with `'wasm-unsafe-eval'`; no WASM/CSP errors |

Screenshots reviewed and saved under `work/robotics-verification/phase4-live-physics/` (gitignored): fixture gallery, weak-torque sag, Studio collapsed/expanded/narrow, and production 60 fps/target views.

### Phase 4 verification

| Check | Result |
|---|---|
| `npx tsc --noEmit --incremental false` | Pass |
| `npm run lint` | Pass |
| `npm run build` | Pass (after the Next.js upgrade reminder retry) |
| `npm test` | Pass — **762 tests, 0 failures** (750 prior + 3 servo-controller + 7 simulation + 1 Studio source split + 1 CSP test) |
| Headless MuJoCo checks | Rated hold, speed-limited target motion, weak torque sag, power off/on, reset, jointless static, passive joint, clamping/disposal all pass |

### Phase 4 decisions and notes

- Servo control stays in one pure function shared by browser worker and headless tests; idle physics holds its last commanded torque so gravity sag is visible when limits are lowered.
- Viewport overlays are 3D-scene independent; the physics panel leaves the robot visible at Studio's center-column size and collapses to a single header row.
- The pre-existing Studio circuit loop (always publishing simulator snapshots every frame) is left untouched in Phase 4; it does not affect production 60 fps physics/rendering and can be optimized separately if desired.
- Next.js security upgrade recommendation remains pending user decision.

## Phase 5 — Circuit, firmware, and physics together

### Files

- `lib/robotics/bindings.ts` + `.test.ts` — pure circuit-snapshot → joint-drive resolver with binding statuses.
- `lib/robotics/demo-project.ts` — complete 3-DOF arm + 3 servo + 3 pot demo project used by the dev Studio lab and tests.
- `lib/circuit/potentiometer.ts` + `.test.ts` — pure pot helpers (clamp, set, angle/drag, wheel/keyboard, effective value, live overrides).
- `lib/simulator/engine.ts`, `lib/simulator/multi-board.ts` + `live-project.test.ts` — silent live project updates for running sketches.
- `lib/robotics/simulation.ts` — per-joint drive enable/targets on top of Phase 4 servo control.
- `app/robot-physics-protocol.ts`, `app/robot-physics.worker.ts` — per-joint drives, playback speed, and command-triggered state updates.
- `app/robot-pot-inputs.tsx` — 3D Inputs overlay rows and collapsible panel.
- `app/robot-viewport.tsx` — circuit-driven mode with shared lifecycle sync, read-only binding statuses, 3D Inputs overlay, persisted collapse and mutual-exclusion layout.
- `app/studio.tsx` — binding resolver wiring, shared lifecycle/reset, live pot fast path, schematic pot dial control, direct-DOM updates, Undo/Redo robot identity preservation, wire-route signature guard.
- `app/lab/studio/page.tsx` + `app/lab/studio/dev-compile-fallback.tsx` — dev Studio lab now opens the 3-DOF arm demo and uses Studio's local-compile fallback when the auth-gated `/api/compile` returns 401 (product endpoint unchanged).
- `app/globals.css`, `app/schematic-symbols.css` — drive status rows, 3D Inputs panel, schematic pot dial surface, CSS-attribute live badges.
- `package.json`, `tests/studio-components.test.mjs` — new tests registered and Phase 5 source regression checks.

### Binding resolver

`resolveRobotJointDrives(robot, project, snapshot)` is pure and consumes real `SimulatorSnapshot`s. For every actuator-bound joint it resolves the physical chain in order:

1. `unbound` — bound `componentId` is missing or is not a servo (`servo`, `sg90-servo`, `mg996r-servo`).
2. `unwired` — servo `SIG` does not reach an addressable board I/O pin (using the same electrical graph as the schematic wiring resolver).
3. `not-attached` — no attached sketch `Servo` instance on the snapshot matches that board + pin (wrong pin or missing `attach()`).
4. `unpowered` — the servo's simulator `componentState.powered` is false (for generic `servo`, falls back to checking VCC on a compatible board rail and GND on a board ground).
5. `active` — all of the above pass.

Target mapping: `clamp(offsetDeg + direction * servoAngleDeg, limits.minDeg, limits.maxDeg)` (servo command remains 0–180°). Only `active` bindings set `enabled: true`; every actuator joint receives a drive entry, so inactive joints get zero torque in MuJoCo while targets still report the mapped sketch command where one exists. Passive joints and non-servo joints are omitted. Tests use real snapshots for all five statuses, individual vs supply-wide unpowered servos, mapping/clamping, direction/offset, passive omission, and demo-project schema validity.

### Demo project

`createRoboticsArmDemoProject()` builds Arduino Uno + SG90 waist servo (D9) + two MG996R servos (D10/D11) + three potentiometers (A0–A2) + external 5 V servo supply + common ground, with sketch `analogRead → map(0..180) → Servo.write`. At the default 50% pot positions the 90° commands map to the arm's home pose (`offset −90 + 90 = 0°`). `/lab/studio` uses it for live demos; the lab's `DevCompileFallback` only turns the auth-gated `/api/compile` 401 into Studio's existing local-compile catch path.

### Shared circuit + physics lifecycle

- Studio builds `robotLifecycle = { running: snapshot.status === "running" && buildState !== "error", playbackSpeed: snapshot.speed, resetToken, onToggleRunning, onResetPose }` and passes it with resolved drives, bindings, pots, and pot handlers to `RobotViewport` (manual mode remains for `/lab/robot` when no lifecycle is passed).
- Bottom-bar Run/Pause, physics-panel Play/Pause, speed select, Step, and reset (now `resetSimulation`: `simulator.reset()` + reset-token increment) drive both sides. The viewport sync effect sends `setRunning`, `setPlaybackSpeed`, `setJointDrives`, and `reset` (re-applying current drives after reset).
- Worker `playbackSpeed` scales elapsed time before the fixed-step accumulator; 2× and 0.5× were verified in the browser. State messages flagged `forceUpdate` bypass the 100 ms telemetry throttle for command responses, so Reset immediately shows 0 time and home pose even while paused.
- Sketch-only edits and circuit-only edits do not change the robot model identity: the circuit pauses/resets its sketch as usual, physics pauses, and the robot pose is preserved and resumes when Run is pressed again. Robot geometry edits still compile a fresh worker and reset. `restoreProjectSnapshot` keeps the same `robotics` object across Undo/Redo when robot JSON is unchanged, preventing sketch/pot undo from resetting the 3D worker.
- Physics panel in circuit mode shows a drive-status row per actuated joint (`Active`, `Unpowered`, `Not attached`, `Unwired`, `Unbound`) instead of manual targets; the Joints panel uses the same binding status for its status line. The Servos checkbox remains an emergency master torque switch.
- Live-sketch silent update is implemented as `updateProjectLive(project)` on `ArduinoSimulator` and `MultiBoardSimulator`: it updates project/device configuration without notifying listeners or resetting time; any change to board/code/programs/components/connections falls back to `attachProject()`.

### Live potentiometer fast path

- `lib/circuit/potentiometer.ts`: integer-percent `clampPotValue`/`setPotValue`, `potAngleDeg` (270° sweep), pointer angle/delta helpers, `potValueFromAngleDrag`/`potValueFromLinearDrag`, `potWheelDelta`, keyboard deltas/absolute keys, `effectivePotValue`, and immutable `applyPotOverrides`.
- Studio pot gestures live entirely in `potGestureRef`/`potOverridesRef` (plus pointer/key/wheel helper refs); a gesture captures the original project/value, `updatePotDrag` writes only the DOM and calls `simulator.updateProjectLive(applyPotOverrides(...))`, and auto-starts an idle simulation on first change. `commitPotDrag` issues a single `commitProject` Undo entry; `cancelPotDrag` restores the live simulator project and DOM with no commit. No React state update, no localStorage write, and no wire-route request occurs during the drag (the wire-route effect skips identical geometry signatures).
- Schematic pot dial (`data-pot-control`): circular drag around the dial center with pointer capture, Arrow/Page/Home/End keys, native non-passive wheel listener delegated at the viewport (prevents canvas zoom/page scroll), double-click reset to 50%, and Escape cancel. The dial CSS variable, `aria-valuenow`, and `%` badge (`data-value`, styled with `::after { content: attr(data-value) }`) are updated directly in the DOM; a dependency-less `useLayoutEffect` re-applies active overrides if a simulator snapshot re-renders the schematic mid-drag.
- 3D Inputs overlay (`RobotPotInputs`): one native horizontal range slider per potentiometer with direct-DOM `%` badge, pointer drag, Arrow/Page/Home/End keys, Escape cancel, double-click reset, native non-passive wheel with 260 ms debounced commit, and an uncontrolled input synced only from committed project values. The overlay is collapsible with persisted key `cirkitra.robot-pot-inputs-collapsed.v1`; opening Inputs collapses Joints and vice-versa so panels cannot overlap at narrow Studio sizes, and collapsed Inputs sits below the Reset-view button.

### Phase 5 browser verification (2026-12-31, Chromium)

| Scenario | Observed |
|---|---|
| Demo project | 9 components, 3 pots, 3 servos; schema-valid; Run builds via local fallback and simulates; no problems reported |
| Circuit → 3D drive | All three bindings `active`; home hold waist `0.00°`, shoulder `0.31°`, elbow `90.31°`, 0 contacts, ~`1010 steps/s` |
| 3D Input drag pot_waist 50→75 | Badge/input `75%`; latest drive `waist {targetDeg:45, enabled:true}`; **0 storage writes**, **0 wire-route requests**, 1 `setJointDrives` while running; commit saves once and enables Undo; waist settles `45.00°` / target `45.0°`, shoulder `45.61°`, elbow `90.21°`, 0 contacts |
| Schematic agreement | Waist pot badge `75%`, dial style `--symbol-pot-value: 75%`; waist servo horn `rotate(45 …)`, shoulder horn `rotate(45 …)`, elbow horn `rotate(0 …)` after smoothing; circuit running |
| Schematic pot dial | Circular pointer drag 50→75: live badge/dial/aria updated; no storage/routing/undo during drag; one commit → Undo once returns 50% and disables Undo; Escape cancel restores 50% and makes no commit; wheel updates 50→52 (`preventDefault`, zoom stays 20%, commits once after debounce); ArrowRight 50→51, PageUp 51→61, Home/End, double-click resets 61→50; each gesture produced exactly one Undo step |
| 3D Inputs overlay | Pointer drag commits once; ArrowRight 50→51; wheel +2 with `preventDefault` and debounce; Escape during key gesture restores original 53% without commit; double-click reset to 50%; Undo syncs input/badge to 53% |
| Auto-start from idle | Dragging shoulder pot from stopped state builds/runs the sketch; drives become active; shoulder reaches `45.61°` at target `45.0°`; build button `Build ready` |
| Shared pause/play/reset | Pause freezes `simTime` (`0.000` delta over 700 ms, `steps=0`); Play resumes ~`968 steps/s`; bottom-bar Reset stops both, shows robot home `0/0/90` at simTime `0.000`, drives `not-attached`; Play again resumes circuit + physics at pot targets |
| Playback speed | 2× measured `+2.178 s` sim per 1 s real and ~`2028 steps/s`; 0.5× measured `+0.545 s` per 1 s real; restored 1× |
| Sketch-only edit | Invalid edit paused physics (`simTime` frozen) and preserved robot pose `45.61°`; restoring/rerunning resumed from `45.61°` without resetting home |
| Unpowered servo goes limp | Disabled supply via Inspector checkbox: all bindings `unpowered`, torque `0.000 N·m`, arm sagged to shoulder `100.02°` / elbow `139.17°` (limits/ground), 4 contacts while sim still running; re-enabling recovered `active` drives at `45.61° / 90.21°`, 0 contacts |
| Undo/redo state | Undo while in 3D Robot view keeps the same viewport/worker running (no loading remount; simTime continues), input/badge revert to 53% |
| Layout (570×606) | 3-DOF panel numbers: physics panel `clientH 124 = scrollH 124`, no horizontal overflow; physics/inputs/joints/caption/Reset view do not overlap; expanded Joints collapses Inputs (header below Reset view, y 176–209 vs joints y 212+) |
| Manual lab regression | `/lab/robot` still renders all fixtures in `manual` mode with sliders, ~`969 steps/s`, no console errors; `fps=144.5` (Compositor limit/headless) |
| Production bundle | Temporary env-gated lab exposure (reverted): Run starts circuit+physics under production CSP, 3D Robot `142.8–142.9 fps` over two 1 s windows, ~`969–988 steps/s`, Inputs keyboard changes 50→51% and enables Undo; console only expected lab-auth 401/analytics noise, no robotics errors |
| Console | Fresh-tab dev and production runs: no non-401 errors/warnings during pot dial, wheel, keyboard, Esc, double-click, drag, undo, unpowered, reset, speed tests |

Bugs found and fixed during Phase 5 verification:
- Telemetry throttle skipped reset state while paused → added `forceUpdate` state messages.
- React text-node corruption from direct `textContent` updates on badges (removeChild errors, stale badge after undo) → badges now use CSS `attr(data-value)` and direct attribute updates.
- Passive React `onWheel` warning on schematic pot → native non-passive delegated wheel listener.
- Collapsed Inputs header overlapped expanded Joints panel → collapsed panel moved below Reset view and initial state prevents both panels expanded.
- Undo/Redo deep-cloned robotics on every sketch edit, resetting the 3D worker → `restoreProjectSnapshot` preserves robot identity when unchanged.

Screenshots saved under `work/robotics-verification/phase5-circuit-physics/` (gitignored).

### Phase 5 verification

| Check | Result |
|---|---|
| `npx tsc --noEmit --incremental false` | Pass |
| `npm run lint` | Pass |
| `npm run build` | Pass (after the Next.js upgrade reminder retry) |
| `npm test` | Pass — **775 tests, 0 failures** (762 prior + 5 pot helpers + 4 bindings + 2 live project + 1 simulation + 1 Studio source) |
| Headless | Binding status matrix, demo schema/simulation, live simulator updates (silent/no reset/topology fallback), per-joint drive torque gating, pot helpers all pass |

### Phase 5 notes

- Generic `servo` has no DeviceRuntime power state yet; the resolver's fallback only sees board rails for that legacy type, while SG90/MG996R use the simulator's full supply/ground state (including external DC supplies).
- Pot values are whole percents (`0–100`); the simulator continues to use its normalized circuit model (no analog/electrical detail changes here; Phase 8 handles supply droop/current).
- Studio dev harness still shows ~15 fps from the pre-existing circuit render loop; production measured ~143 fps in this browser session while the physics worker ran ~1000 steps/s.
- Next.js security upgrade recommendation remains pending user decision.

## Phase 6 — AI robot generation

### Files

- `lib/robotics/ai/decision.ts` + `.test.ts` — pure robot-stage decision rules: robot/mechanism intent, gripper requirement, servo component listing/models, binding compatibility, and generate/edit/keep/remove/skip decisions.
- `lib/robotics/ai/design.ts` + `.test.ts` — mechanical-only catalog + part field contract, reference archetypes, structure/binding/gripper/output prompt guidance, per-kind robot output JSON schema, structured user payload/repair prompt builder, and repair instructions.
- `lib/robotics/ai/validate.ts` + `.test.ts` — deterministic validator (schema, distinct real servo bindings + centered offset, grounded/connected tree via schema, joint-origin geometry, gripper rule, electronics rejection) and a short headless MuJoCo probe.
- `lib/robotics/ai/generate.ts` + `.test.ts` — provider-agnostic robot generation with bounded repair loop (max 3 repairs), progress events, fenced JSON handling, and value-returned failures.
- `app/api/ai/generate/implementation.ts` + `route.test.ts` — attaches the robot stage after the validated final circuit, adapts `generateJsonContent` (structured JSON, deadline, transient retries, usage accounting), maps robot progress to the `"robot"` stage, merges warnings, and guarantees robot failure never fails the circuit.
- `next.config.ts` — `serverExternalPackages: ["@mujoco/mujoco"]` keeps the server-side validation probe's Wasm loader external so it resolves its sibling `mujoco.wasm` from `node_modules` at runtime (browser worker aliasing unchanged).
- `lib/robotics/bindings.ts` + `bindings.test.ts` — generic-`servo` power fallback accepts ground-symbol returns (matching the circuit solver's SG90/MG996R `powered` semantics).
- `app/globals.css` — narrow-canvas container query (`@container schematic (max-width: 440px)`) hides zoom controls so the Schematic/3D Robot switch remains clickable.
- `package.json`, `tests/studio-components.test.mjs` — new tests registered and Phase 6 source regression test added.

### Decision rules

- Robot stage runs only when the circuit contains at least one servo component and the request is robot/mechanism-like (or an edit has a previous robot to keep/repair).
- Create: robot prompt + servos → `generate`; robot prompt without servos → `skip` + clear warning; unrelated prompt → `skip` silently.
- Edit with previous robot: explicit robot edits (`remove the gripper`, `make the arm longer`, DOF/geometry/redesign verbs) → `edit` with previous robot context; broken/changed servo bindings (removed/renamed/retyped or count mismatch) → `edit`/repair with previous robot; unrelated circuit/control edits → `keep` with the exact existing robot and no provider call; removing all servos → `remove` + warning; invalid previous robot → regenerate.
- Control-only edits such as `Add a potentiometer for the shoulder` are recognized as circuit edits and keep the robot.
- Gripper rule: arm-like robots require exactly one end-link gripper unless explicitly excluded (`no/without/remove/do not include … gripper/claw/end effector`); explicit exclusion becomes `forbidden`; pan-tilt/unknown prompts default to `optional`.

### Provider stage and failure isolation

- `runRoboticsGenerationStage` runs after the final circuit envelope (including common-ground repair) and uses `generateJsonContent` with the robot system instruction, JSON request payload, robot JSON schema, `maxOutputTokens: 24_576`, the shared request deadline, transient provider retries, abort signal, and the same `collectUsage` callback so robot tokens are included in the single billing finalization.
- Robot design uses structured JSON output (`responseMimeType: application/json` + `responseJsonSchema`). Provider errors, timeouts, truncation, invalid JSON, validation failures, or unexpected exceptions all become warnings; the validated circuit is still returned. If an explicit robot edit fails while the previous robot still has compatible bindings, the previous robot is kept with a warning; otherwise no robot is attached.
- Robot warnings are merged into the top-level `warnings` returned by the route, which Studio appends to the assistant message metadata. Robot progress streams on the `"robot"` stage with details such as `Designing the 3D robot mechanics and servo bindings.` and `Repairing the 3D robot design (1/3).`

### Deterministic validation

Order: electronics/mechanical-only rejection → `safeParseRoboticsProject` (strict unknown fields, limits, grounded root, single connected tree, masses/inertia) → bindings (one distinct real servo per joint, joint count equals servo count, `servoModel` matches component type, `offsetDeg = homeDeg − direction × 90`) → gripper rule (count/leaf-link) → geometry (joint origin ≤ 0.03 m from parent link AABB; child link AABB ≤ 0.035 m from local origin) → MJCF compile → headless MuJoCo probe.

- Probe: compile MJCF, then 250 fixed steps powered hold at home with the rated servo controller, followed by 150 limp steps with zero torque. Checks finite state, joint limits (0.08 rad powered / 0.12 rad limp tolerance), and joint speed stability (≤ 200 rad/s); deletes `MjData` and `MjModel` in `finally`.
- Repair loop: initial attempt + up to 3 repairs (`ROBOT_GENERATION_MAX_REPAIR_ATTEMPTS = 3`), feeding the rejected response, validation issues, and issue-targeted repair instructions back to the model; provider failures/truncation stop immediately.

### Live candidate verification (real Gemini `gemini-3.5-flash-lite`, three core prompts)

Run through the route with real provider calls, mocked billing adapters, and the real headless probe; artifacts in `work/robotics-verification/phase6-ai-robots/` (gitignored):

| Prompt | HTTP | Robot links/joints | Gripper | Validation | Headless probe | Duration |
|---|---|---|---|---|---|---|
| Create a new 3-DOF robot arm with 3 servos, with one potentiometer controlling each servo. | 200 | 4 links / 3 joints (`waist`, `shoulder`, `elbow` → `servo1..3`, generic) | 1 | Pass | Pass, 400 steps | ~10 s |
| Build a 2-DOF pan-tilt mount with two servos and two potentiometers. | 200 | 3 links / 2 joints (`yaw`, `tilt` → `servo1..2`, generic) | 0 | Pass | Pass, 400 steps | ~9 s |
| Create a 4-DOF robot arm with 4 servos and a gripper. | 200 | 5 links / 4 joints (`waist`, `shoulder`, `elbow`, `wrist_joint` → `servo1..4`, generic) | 1 | Pass | Pass, 400 steps | ~8 s |

All three passed on their first robot attempt after the schema fixes below; circuits validated through the route, sketches compiled/simulated, and generated circuit warnings (e.g. external servo supply guidance) were preserved alongside robot warnings.

### Phase 6 browser verification (2026-12-31, Chromium 826×622)

- Loaded the live-generated 3-DOF candidate into the dev Studio lab via the local project cache, confirmed `3D Robot` tab appears, opens the lazy viewport, and `__cirkitraRobot.getViewportState()` reports `status: "ready"`, `view: "robot"`, 4 links / 3 joints.
- After the responsive CSS fix, the `3D Robot` tab receives pointer hits (`elementFromPoint` = the tab button; zoom controls hidden at narrow canvas width).
- Run starts the shared circuit + physics lifecycle: all three bindings become `Active` (generic servo ground-symbol fix), physics panel shows `Running`, joints hold home (`Waist 0.0°`, `Shoulder 0.2°`, `Elbow 90.2°`).
- Focused 3D Inputs slider for Potentiometer 1 and pressed PageUp three times (50% → 80%, three Undo-worthy values in the input); after 1.8 s the joint panel showed `Waist Joint 8.8° · Active · 1.50 N·m` with the 3D arm rotated; screenshot saved.
- Console: only expected dev-lab 401 auth noise (`/api/ai/usage`, Supabase projects); no robotics/worker/CSS errors. Temporary probe endpoint used to verify production server can load MuJoCo (`ok: true`, 400 steps) was removed.

### Bugs found and fixed during Phase 6 verification

1. **Gemini rejected the robot JSON schema (HTTP 400 INVALID_ARGUMENT, too many states)** — nested `minItems`/`maxItems` bounds on links/joints/parts arrays exploded constrained-decoding states. Removed bounds from nested container arrays (kept vec3 length and warnings bound); deterministic schema still enforces the limits. Regression: design schema test asserts no nested bounds.
2. **Flat part schema caused cross-kind fields** (`fingerLength`/`opening` on every part, then `height` on fasteners) — switched to per-kind `anyOf` branches with only each kind's fields and required `kind`/`origin`/`material`, added explicit `PART FIELD CONTRACT` to the prompt, fixed the footer recipe wording (`height/2` → radius/length), and added a field-specific repair instruction. Regression: branch field tests + prompt/repair assertions.
3. **Narrow canvas toolbar overlap** — zoom controls covered the 3D Robot tab at canvas widths ≤440 px; added container-query layout that hides zoom controls and uses `tools title` columns. Regression: CSS source assertion.
4. **Generic servo marked Unpowered with ground symbols** — `resolveServoPowered` ignored `ground` endpoints even though the circuit solver treats ground symbols as common ground for SG90/MG996R. Now accepts ground-symbol returns. Regression: bindings test with active generic servo + VCC/GND wire removal cases.
5. **Gripper removal prompt treated as required** — expanded explicit exclusion verbs (`remove/delete/drop/detach/does not/doesn't`) so `Remove the gripper from the robot arm` yields `forbidden` and still triggers an explicit robot edit. Regression: decision tests.
6. **Earlier live schema failure** — original robot schema had a flat union and no maxItems fix; covered by items 1–2 above.

### Phase 6 verification

| Check | Result |
|---|---|
| `npx tsc --noEmit` | Pass |
| `npm run lint` | Pass |
| `npm run build` | Pass (after Next.js upgrade reminder retry) |
| `npm test` | Pass — **817 tests, 0 failures** |
| Real live candidates | Pass — 3/3 core prompts; deterministic validation + headless MuJoCo probe (400 steps) |
| Production Node MuJoCo load | Pass — temporary production route returned `{ ok: true, steps: 400 }`; route removed and rebuilt |
| Browser Studio integration | Pass — generated candidate opens 3D tab, active bindings, home hold, pot movement, clean console |
| Known advisory | Next.js 16.4.0 security upgrade still pending user decision |

### Phase 6 notes

- Full live app/API prompt QA across all Phase 6B core and edge prompts (including live browser edits/failures) is intentionally deferred to Phase 6B; the three live candidates above were executed through the route with mocked billing adapters and injected into the dev lab for the browser physics check.
- Generated circuits commonly use generic `servo` components and board 5V power with ground symbols; generic servo power resolution now matches SG90/MG996R behavior for ground-symbol returns, while external-supply voltage checks for generic servos remain the legacy board-rail fallback.
- Gates 0–5 were approved; Gate 6 was approved before Phase 6B.

## Phase 6B — Live prompt QA and hardening

### Method

- Live prompts ran through the real app UI (`/lab/studio`, dev harness) with the `/api/ai/generate` NDJSON route, real Firebase owner session (temporary dev-only login helper minted an owner session cookie, then removed), real Gemini `gemini-3.5-flash-lite` calls, and the real circuit/sketch simulator + MuJoCo validation pipeline.
- The dev lab intentionally keeps projects in local browser cache; cloud-save attempts therefore show expected 401s in the dev harness console/network (owner billing is real and unlimited; no cloud projects were modified). All other console errors were checked as zero.
- Captured projects, analysis JSON, headless probe/motion results, and screenshots live under `work/robotics-verification/phase6b-live/` (gitignored). A temporary capture route and local-token/fault helpers were removed before final verification.
- For each prompt: inspected exact components/wiring/pins/power/ground, sketch compile/simulation diagnostics, robot schema + bindings, physical masses/inertias, deterministic validation + 400-step MuJoCo probe, headless pot-driven motion, browser 3D tab/joint panel/warnings/schematic agreement, console, and screenshot.

### Core prompt results

| Prompt | Circuit / sketch | Robot | Motion / verification | Evidence |
|---|---|---|---|---|
| Create a new 3-DOF robot arm with 3 servos, with one potentiometer controlling each servo. | 8 components (Uno, 3 pots, 3 generic servos, ground), 19 wires; all servos SIG→D9–D11, VCC→5V, GND→board GND + ground symbol; sketch compiles/runs with zero diagnostics, 3 servos attached at 90° | 4 links / 3 joints (`waist`, `shoulder`, `elbow`) bound `servo1..3`, generic; 1 end-link gripper; validation pass; probe 400 steps pass; total mass 1.482 kg, all finite | Headless: all bindings active; pots 20/80% → waist 53°, shoulder −54°, elbow 140°; simulated joints track within 0.22° with 0 contacts. Browser: 3D ready, bindings Active, home hold, pot 50→80% moved waist to 53.0° | `core-01-arm-3dof*.png`, `analysis-core-01-arm-3dof.json` |
| Build a 2-DOF pan-tilt mount with two servos and two potentiometers. | 6 components (Uno, 2 pots, 2 generic servos, ground), 12 wires; servo SIG→D9/D10, VCC→5V, GND→board GND; sketch compiles/runs with zero diagnostics | 3 links / 2 joints (`yaw`, `tilt`) bound `servo1..2`; 0 grippers (rule optional); validation pass; probe 400 steps pass; total mass 0.948 kg | Headless: active; pots 20/80% → yaw 53°, tilt −54°; joints track exactly with 0 contacts. Browser: Active; Potentiometer 1 50→80% moved Yaw to 53.0°; circuit warning shown in assistant meta | `core-02-pan-tilt-yaw-moved.png`, `analysis-core-02-pan-tilt.json` |
| Create a 4-DOF robot arm with 4 servos and a gripper. | 6 components (Uno, 4 generic servos, ground), 12 wires; SIG→D3/D5/D6/D9, VCC→5V, GND→ground symbol; static home sketch compiles/runs with zero diagnostics and 4 servos attached | 5 links / 4 joints (`waist`, `shoulder`, `elbow`, `wrist_roll`) bound `servo1..4`; 1 gripper; validation pass; probe 400 steps pass; total mass 0.987 kg | Headless: active home hold; no pots in this prompt. Browser: 3D ready with Active bindings and gripper visible; editing sketch writes 135/60/120/90 → Waist 45°, Shoulder −30°, Elbow 120.2°, Wrist 0° (all Active) | `core-03-arm-4dof-gripper-home.png`, `core-03-arm-4dof-sketch-moved.png` |

### Edge-case results

| # | Scenario | Result |
|---|---|---|
| 4 | Robot prompt with no servos: “Create a robot-themed LED blinker with one LED and one resistor, with no servos or motors.” | After the negative-constraint fix, circuit has only Uno + resistor + LED (3 wires), no robot, no 3D Robot tab; assistant meta shows “No servo components are in the generated circuit, so no 3D robot model was generated. Add at least one servo component to generate a robot.” Circuit runs with zero diagnostics. |
| 5 | Arm prompt explicitly saying no gripper: “Create a 2-DOF robot arm with 2 servos and 2 potentiometers, with no gripper.” | 6 components / 12 wires; 3 links / 2 joints bound `servo1..2`; gripper count 0 (rule forbidden); validation + 400-step probe pass; active; headless and browser pot 50→80% moved waist to 53.0° with 0 contacts; no gripper visible in 3D. |
| 6 | Edit removing a bound servo: “Remove the elbow servo and its potentiometer from the circuit, update the sketch to control the remaining two servos, and regenerate the robot arm without that joint.” | First live attempt failed validation because the model removed `servo3` then redundantly asked to remove its auto-deleted wires (`operations[2..5].connectionId`). Fixed (see bugs below); retry succeeded: `servo3`/`pot3` removed, sketch updated, robot regenerated as 2-DOF arm (3 links, 2 joints bound `servo1`/`servo2`, 1 gripper); validation + probe pass; Active; pot 50→80% moved waist 53.0°. |
| 7 | Unrelated edit: “Edit the open circuit: increase the loop delay from 15 ms to 25 ms in the sketch.” | Sketch `delay(15)`→`delay(25)`; robot JSON byte-identical to the original core-01 robot; circuit validates; validation + probe pass; no robot provider call/warning; browser 3D Active, pot 50→80% moved waist 53.0°. |
| 8 | Robot provider 503 during robot stage | Real route harness with real Gemini circuit generation + forced robot-design 503: HTTP 200, 8-component circuit valid/runs, no `robotics` saved, warning “3D robot not generated: The 3D robot design service was temporarily unavailable.” plus `robot` progress event. Browser loaded the resulting circuit cleanly with no 3D tab and 0 problems; warning rendering itself was also verified live on core-02/03 and edge-04/09. |
| 9 | Impossible prompt: “Create an 11-DOF robot arm with 11 servos and no gripper.” | Circuit succeeds with 11 servos on D2–D12 (13 components, 34 wires, runs with zero diagnostics); robot stage exhausts 3 repairs because robot limits allow at most 10 joints; no robot saved, no 3D tab, assistant meta shows “3D robot not generated: The 3D robot design did not pass validation after 3 repair attempts.” Screenshot recorded. |

### Schematic agreement check

On core-01 in the browser, after pot 1 changed to 80%: schematic pot badge `80%`, slider `aria-valuenow="80"`, waist servo `--symbol-servo-angle: 53deg` (command 143° − 90° horn offset = 53°), matching 3D Waist Joint 53.0° and the active binding target. Before the generic-servo schematic fix the horn remained at 0° while 3D moved.

### Bugs found and fixed during Phase 6B

1. **Negative part constraints were ignored** (`no servos or motors`, `do not add any servo`): the model still received `servo` in the catalog and requirement counts, so edge-04 generated a servo + robot instead of skipping. Added `lib/circuit/negation.ts` (sentence/comma/parenthesis-aware negation clauses; ignores wiring-constraint verbs like “do not wire/connect X to Y” and parenthetical negation like “(not the bare-chip BME280)”), wired it into discovery + `requestedComponentCounts`, and preserved current project types in edit context so removing one instance does not hide remaining instances of that type. Regression tests cover negated servo/motor discovery/counts, mixed positive/negative requests, and existing complex/expansion prompt suites (27 tests).
2. **Edit patch failed after `remove_component` + redundant `remove_connection`** (edge-06 first attempt): `remove_component` already deletes attached wires, so the model’s extra wire removals failed with `connectionId does not identify a current wire` and the route exhausted repairs. `applyCircuitEditOperations` now treats a wire already auto-removed in the same patch as a harmless no-op (unknown ids still fail), the edit prompt contract states that `remove_component` removes its wires, and repair guidance explicitly tells the model to omit those removals/copy exact ids. Regression test added.
3. **Generic servo schematic horn stayed frozen**: `servoCommandActive` required `electricalState?.powered`, but generic `servo` has no simulator componentState, so schematic horns did not follow sketch commands while 3D moved. Studio now falls back to `resolveServoPowered(project, snapshot, component)` for generic servos (shared with the binding resolver); verified horn 53° at pot 80%. Updated `hardware-artwork.test.ts`.
4. Regressions found while fixing negation: sentence boundaries lost during normalization (`not to an isolated ground symbol` leaked into the next sentence), comma boundaries (`without blocking, show ... OLED`), parenthetical negation leaking into following positive parts, and edit context dropping a type requested for removal. All are covered by the refined matcher, edit-context preservation, and the existing complex/expansion suites.

### Phase 6B verification

| Check | Result |
|---|---|
| `npx tsc --noEmit` | Pass |
| `npm run lint` | Pass |
| `npm run build` | Pass (after Next.js upgrade reminder retry) |
| `npm test` | Pass — **820 tests, 0 failures** |
| Live prompt QA | Pass — 3/3 core prompts, 6/6 edge cases (route-level provider-failure simulation for #8) |
| Browser UX | Pass — generated robots open 3D tab with working MuJoCo physics, Active bindings, joint panel/schematic/warnings agree; no non-lab-auth console errors |
| Cleanup | Temporary dev routes removed, dev server stopped, browser localStorage/session cleared |

### Phase 6B notes

- Generated circuits frequently use generic `servo` components powered from Uno 5V with ground-symbol returns and surface model warnings recommending an external supply; all worked in simulation and 3D, and warnings are surfaced in the assistant meta.
- Core-03 has no pots in the prompt, so its generated sketch writes fixed 90° home angles; sketch-edited commands were used to verify button/sketch-driven joint motion.
- The browser QA used the dev Studio lab with a real owner session and temporary local helpers (removed); no production cloud projects were written. Edge-08 provider failure was exercised through the real route implementation with a forced 503 on robot-design calls (the dev route runs in an isolated worker, so a browser-side fetch patch could not intercept it).
- Next.js security upgrade recommendation remains pending user decision.

## Phase 7 — Engineering editing, export, import, and headless runner

### Files

- `lib/robotics/inspector.ts` + `inspector.test.ts` — pure validated model edits for material, mass, friction, joint limits/home/damping, servo model/torque/speed; resets overrides at derived/rated values; never mutates input; validates via `safeParseRoboticsProject`.
- `app/robot-inspector.tsx` — compact Robot Inspector inside the Physics panel: link cards (material select, mass, friction), joint cards (limits, home, damping, servo model, torque, speed), inline error/status feedback, export buttons, and URDF zip import. Notices are lifted into `RobotViewport` so import success feedback survives physics recompilation.
- `app/robot-viewport.tsx` — replaces the old two-field model settings block with `<RobotInspector>` while keeping one Undo commit and automatic worker recompile/reset per change.
- `lib/robotics/mesh.ts` — deterministic binary STL generator from part collision shapes (boxes/cylinders) in link-local coordinates.
- `lib/robotics/urdf.ts` — URDF export with per-part STL meshes, collision primitives, full inertia, materials, joint limits/dynamics, Cirkitra metadata comment (home angles + actuator bindings), ROS 2 package generator (`package.xml`, `CMakeLists.txt`, URDF + `<ros2_control>`, meshes, controller YAML, launch, RViz config), deterministic stored ZIP; base64 helpers.
- `lib/robotics/xml.ts` — small strict XML parser used by URDF import (rejects DTD/ENTITY, mismatched tags, duplicate attributes, invalid character references).
- `lib/robotics/zip.ts` + `zip.test.ts` — deterministic stored-ZIP writer and strict ZIP reader (store + deflate via `DecompressionStream`), CRC-32, path traversal/absolute path rejection, encryption/ZIP64/method rejection, entry/size/total limits.
- `lib/robotics/urdf-import.ts` — size-limited async URDF archive import: one `.urdf` + referenced meshes; extracts links, revolute joints, limits, mass/CoM/diagonal inertia, damping/friction, box/cylinder geometry and materials; restores Cirkitra home/binding metadata; auto-grounds root with warning; validates + compiles before returning; clear errors for unsupported constructs.
- `lib/robotics/math.ts` — added `rpyRadFromQuat` for URDF origins.
- `lib/robotics/headless.ts` + `headless.test.ts` — deterministic browser-free MuJoCo session runner with sequence validation, target/enabled/servoPower segments, sample steps, optional body poses, fixed 6-decimal rounding.
- `scripts/robot-simulate.ts` + `package.json` script `robot:simulate` — CLI for projects, generated envelopes, or standalone robot JSON with `--sequence`, `--steps`, `--targets`, `--samples`, `--bodies`, `--out`; deterministic JSON output and clear exit codes.
- `app/globals.css` — compact scrollable inspector cards, grid layout, status/error text, visually hidden file input; single-column inspector fields at narrow canvas widths.
- `tests/studio-components.test.mjs` — Phase 7 source regression checks; new test files registered in `npm test`.

### Robot Inspector behavior

- **Links:** material select applies the chosen material to every part in that link (shows `Mixed` when parts differ); mass and friction inputs show effective values; leaving an input blank or entering the derived value clears the override. Every edit validates, commits exactly once through Studio's `commitProject` (one Undo step), and recompiles/resets the physics worker.
- **Joints:** min/max/home limits validate ordering, span ≤ 360°, ±360° bounds, and home containment; invalid changes show an inline `role="alert"` message and revert the input without committing. Damping edits accept optional overrides (blank resets to default 0.02). Servo model switches clear torque/speed overrides to the new model's rated values; torque/speed inputs set overrides or reset when blank/rated.
- **Feedback:** success/error messages stay in the Physics panel; invalid inputs never mutate the project.

### Exports

- **MJCF XML:** deterministic `compileRobotToMjcf` output downloaded as `<slug>.xml`. Verified to open/step in official `@mujoco/mujoco` Wasm (same engine as the app) including edited mass/torque/limits/damping.
- **URDF bundle zip:** `<slug>.urdf` + `meshes/<link>_part<index>.stl` (one binary STL per mechanical part, 16 meshes for the 3-DOF fixture). Visuals use the STL meshes with named global materials; collisions use box/cylinder primitives; inertial origin/mass/full inertia and joint origin/axis/limits (radians, effort N·m, velocity rad/s) and dynamics damping/friction are emitted. A valid XML comment carries base64 `cirkitra-robot-metadata` (`homeDeg`, actuator bindings) for lossless round-trip of Cirkitra-specific fields that standard URDF lacks.
- **ROS 2 description package zip:** `<package>_description/` containing `package.xml` (format 3, ament_cmake, runtime deps), `CMakeLists.txt` installing `config launch meshes rviz urdf`, `README.md`, `urdf/<slug>.urdf` with `<ros2_control>` (`mock_components/GenericSystem`, position command + position/velocity state interfaces per revolute joint), `meshes/*.stl`, `config/ros2_controllers.yaml` (`joint_state_broadcaster` + `joint_trajectory_controller` with joint list), `launch/display.launch.py` (`robot_state_publisher`, `joint_state_publisher_gui`, `rviz2`), and `rviz/view_robot.rviz`. ZIP bytes are deterministic (fixed timestamps/attributes/stored method).

### URDF import behavior and limits

- Limits: archive ≤ 8 MiB, ≤ 256 entries, each ≤ 8 MiB, total ≤ 32 MiB, XML ≤ 2M chars; exactly one `.urdf` entry required; mesh references (`package://` or archive-relative) must exist in the archive.
- Supported: URDF `<link>` with box/cylinder visual or collision geometry, inertial mass/CoM/diagonal inertia (off-diagonal terms produce a warning and are preserved as diagonal only), top-level/inline material colors or names mapping to Cirkitra materials, `<joint type="revolute">` with limit/origin/axis/dynamics, our metadata comment restoration, and vertical auto-grounding of the root link with warning.
- Explicit unsupported errors: `<sphere>`, mesh-only geometry, fixed/continuous/prismatic/planar/floating joints, mimic joints, rotated joint origins (`rpy ≠ 0`), rotated inertial frames, missing limits, non-zero/absolute mesh paths, missing referenced meshes, malformed XML/DTD, encrypted/ZIP64/traversal/multi-disk archives, duplicate/unknown links, and Cirkitra schema violations (link/joint/part limits, disconnected trees, grounding failures after auto-ground).
- Imported robots are validated with `safeParseRoboticsProject` and compiled with `compileRobotToMjcf` before returning; imported primitive geometry becomes `plate` (box) and `disc` (cylinder) parts with mapped materials/origins/rotations.

### Headless runner

```bash
node --experimental-transform-types scripts/robot-simulate.ts work/robotics-verification/phase7-engineering/demo-project.json \
  --sequence work/robotics-verification/phase7-engineering/sequence.json \
  --out work/robotics-verification/phase7-engineering/headless-a.json
# or
npm run robot:simulate -- <project-or-robot.json> --steps 600 --targets '{"waist":30,"elbow":70}' --samples 0,300,600 --bodies
```

Sequence JSON accepts `{ steps, targets?, enabled?, servoPower?, sampleSteps?, includeBodies? }`, an array of segments, or `{ initialTargets?, initialEnabled?, servoPower?, segments: [{ steps, targets?, enabled?, servoPower? }] }`. Unknown/invalid joint ids, non-finite targets, empty segments, >1,000,000 total steps, and conflicting top-level/segment fields are rejected. Output includes schema version, robot summary, timestep, sample/final joint angle/target/torque/enabled states, contacts, optional body positions/quaternions, and a finite/contacts summary, rounded to 6 decimals with sorted keys. Two CLI runs on the same inputs produced identical SHA-256 (`4F4DEAB2…`).

### Opening exports in MuJoCo, Gazebo, and ROS 2

- **MuJoCo:** save the downloaded `<slug>.xml` and open it with `python -m mujoco.viewer --mjcf <slug>.xml` (or load via `mujoco.MjModel.from_xml_path`). The model includes the ground plane, home keyframe, joint limits/damping, and torque motors (`ctrl` in N·m ± rated torque). Note that browser Cirkitra maps servo angles to joint targets with a PD controller, while exported MJCF exposes raw torque motors; use `ctrl` values accordingly.
- **Gazebo:** unzip the URDF bundle (`<slug>.urdf` + `meshes/`) or the ROS 2 description package. URDF uses meters, Z-up, STL meshes, box/cylinder collisions, inertials, limits, and damping; from a sourced ROS 2/Gazebo environment run `gz sdf -p $(pwd)/<slug>.urdf` (or spawn via `ros_gz_sim`) to inspect/convert the model. For the package URDF, `package://<pkg>/meshes/...` resolves after installing the package.
- **ROS 2:** unzip the `_description` package into a workspace `src/`, run `colcon build --packages-select <pkg>`, `source install/setup.bash`, then `ros2 launch <pkg> display.launch.py` to view the robot in RViz with joint state GUI. The URDF `<ros2_control>` block uses mock hardware with position command and position/velocity state interfaces; `config/ros2_controllers.yaml` defines `joint_state_broadcaster` and `joint_trajectory_controller` for use with `ros2_control`/`controller_manager` (mock hardware, not a physical servo driver).

### Phase 7 verification (2026-12-31)

| Check | Result |
|---|---|
| `npx tsc --noEmit` | Pass |
| `npm run lint` | Pass |
| `npm run build` | Pass (after Next.js upgrade-reminder retry) |
| `npm test` | Pass — **840 tests, 0 failures** |
| Exported MJCF in official MuJoCo | Pass — compiled XML parsed/stepped via `@mujoco/mujoco` Wasm; browser-downloaded edited XML also parsed/stepped, edited servo/torque/limits/damping present |
| Independent archive/XML checks | Pass — Python `zipfile.testzip()` CRC OK for URDF/ROS bundles; `package.xml`/URDF parsed with ElementTree; launch file passed `py_compile` |
| URDF import round-trip | Pass — ROS package and standalone bundle imported; schema/compile pass; headless MuJoCo stepping passes; bindings active against demo circuit; external primitive URDF auto-grounded; unsupported constructs produce clear errors |
| Headless CLI | Pass — byte-identical SHA-256 across two runs; targets/disabled joints/servo power/passive joints/body poses validated |
| Browser QA (Chromium 826×622, `/lab/studio` dev lab) | Pass — inspector edits (material, mass, friction, limits, home, damping, servo model, torque, speed) persisted and recompiled; one Ctrl+Z Undo restored mass; invalid elbow max limit showed inline alert and reverted; mass 1.25 kg confirmed in localStorage; exported MJCF/URDF/ROS 2 downloads captured and independently validated; imported 4-DOF ROS package (5 links/4 joints, restored bindings) and 3-DOF standalone bundle recompiled to ready; imported 3-DOF ran with all bindings Active; bad zip showed clear inline error and kept model; panel had no horizontal overflow (`clientW = scrollW = 127`) |
| Evidence | `work/robotics-verification/phase7-engineering/` — exported artifacts, browser downloads, headless output/hash, screenshots (gitignored) |

### Phase 7 notes

- URDF/Gazebo import/export is intentionally primitive-focused; arbitrary mesh-only URDF robots are rejected with a clear message instead of approximated into misleading geometry.
- Full inertia off-diagonals are exported in URDF; Cirkitra's schema supports diagonal inertia only, so URDF import preserves diagonal terms and warns when off-diagonals were present.
- The dev-lab browser session shows expected `/api/ai/usage` and cloud-save 401 noise only (no right-side Supabase auth in the local harness); no robotics or inspector errors occurred.
- Next.js `16.4.0` security upgrade recommendation remains pending user decision.

## Phase 8 - Electrical-mechanical realism

### Files

- `lib/robotics/electrical.ts` + `electrical.test.ts` - pure servo electrical model plus multi-joint monitor: voltage scaling, brownout taper/holdoff, load-dependent current, stall candidate/duration, over-current threshold, warnings, and `ServoSupplyLoad` output.
- `lib/simulator/servo-loads.ts` - shared simulator load type (`currentA`, status flags, `availableTorqueNm`).
- `lib/simulator/power.ts` - Thevenin source model for supply resistance (`outputResistance` on `dc-supply`/`battery-9v`, `internalResistance`/`outputResistance` on `battery-cell`; non-zero resistance inserts an internal source node + series resistor, zero stays ideal) and servo current branches between `VCC` and `GND`.
- `lib/simulator/devices.ts` - smooths servo current demand (80 ms time constant) before each DC solve, publishes servo component-state readings (`voltage`, `current`, `availableTorque`, `angle`, `signal`) and statuses (`Weak supply`, `Brownout`, `Over-current`, `Stalled`), and supports legacy generic `servo` parts as well as SG90/MG996R screenshot components. Servo supply presence is wiring-based; voltage magnitude drives torque/speed scaling.
- `lib/simulator/engine.ts`, `lib/simulator/multi-board.ts` - live `setRobotServoLoads(loads)` path to every board runtime without resetting the simulation.
- `lib/circuit/simulation-properties.ts`, `lib/circuit/screenshot-components.ts` - editable `outputResistance`/`internalResistance` properties (defaults `0`, preserving ideal-source behavior unless configured).
- `lib/robotics/simulation.ts`, `app/robot-physics-protocol.ts` - per-drive `torqueScale`/`speedScale` inputs applied to servo torque and no-load speed limits; joint telemetry buffer extended to 5 floats with `angularVelocityRadPerSec`; snapshot exposes angular velocity.
- `lib/robotics/schema.ts` - optional `sensors?: RobotSensorBinding[]` (`{ componentId, jointId }`) with strict validation (unique component/joint, known joint, id limits).
- `lib/robotics/sensors.ts` + `sensors.test.ts` - AS5600 joint-angle mapping (`normalizeSensorAngleDeg` wraps physical angles into `[0, 360)`), `resolveRobotSensorReadings`, and immutable `applyRobotSensorFeedback` live project overrides.
- `lib/robotics/inspector.ts` - `commitAddSensor` / `commitRemoveSensor` validated one-Undo edits.
- `lib/robotics/demo-project.ts` - `createRoboticsClosedLoopDemoProject()` (AS5600 on the elbow, `OUT -> A0`, proportional feedback sketch with 75° setpoint) and `createRoboticsElectricalDemoProject("weak" | "strong" | "stall" | "closed-loop")`.
- `app/studio.tsx` - electrical feedback loop: viewport telemetry (~20 Hz feedback throttle) -> `resolveRobotElectricalSupplies` + `evaluateRobotElectrical` -> `robotDrives` with voltage scales + `simulator.setRobotServoLoads` -> circuit DC solve; sensor readings feed `simulator.updateProjectLive` (never committed to history); electrical warnings join `circuitMessages`/Problems; cleanup clears loads and restores the base project when leaving the 3D tab or recompiling; dev debug API adds `getElectricalState()` and `getSensorReadings()`.
- `app/robot-viewport.tsx` - telemetry now includes angular velocity and calls `onTelemetry`; warnings list (`Electrical warnings`), per-joint electrical metrics/status, sensor feedback labels, rolling SVG chart (72 points; angle, target, torque, current, voltage) with joint tabs, `data-*` attributes for electrical state; keeps 100 ms display throttle and 50 ms feedback throttle separately.
- `app/robot-inspector.tsx` - Feedback section: bind a joint to an AS5600 component in the circuit, remove bindings, and see current mappings; props accept `sensorComponents`.
- `app/globals.css` - warning list, sensor feedback labels, inspector sensor rows, electrical joint lines, chart tabs/SVG/legend, internal joint-list scrolling so the chart stays visible; compact two-column inspector fields.
- `app/lab/phase8/page.tsx` - dev-only Phase 8 lab (`?scenario=weak|strong|stall|closed-loop`).
- `tests/studio-components.test.mjs` - Phase 8 source regression test; new test files registered in `npm test`.

### Servo electrical model

- **Voltage scaling:** `nominalRatio = clamp(V / nominalVoltageV, 0, 1.25)`; below `minVoltageV`, a linear brownout ramp (`floor = max(0, minVoltageV - 0.8 V)`) multiplies torque and speed; at/below the floor torque/speed are zero and brownout is reported. `availableTorque = ratedTorque * torqueScale`, `availableSpeed = ratedNoLoadSpeed * speedScale`.
- **Current draw:** `max(holdingCurrentA, min(stallCurrentA, noLoadCurrentA * speedFraction + stallCurrentA * torqueLoadFraction))` where torque fraction uses rated stall torque and speed fraction uses available no-load speed. At rest with no load the servo draws holding current; free-running draws no-load current; a saturated blocked servo draws stall current.
- **Stall detection:** candidate when torque reaches ≥98% of available torque, speed is ≤8°/s, and position error remains ≥5°; the monitor accumulates time and reports stalled after ≥0.25 s. Over-current is flagged at ≥80% of rated stall current.
- **Brownout holdoff:** once brownout occurs, torque stays off for a 0.25 s simulated-time holdoff to avoid chatter; if supply voltage recovers above the floor the servo retries after the holdoff. Brownout removes torque and current draw; weak supply reports the reduced percentage.
- **Warnings:** `ROBOT_WEAK_SUPPLY`, `ROBOT_SERVO_BROWNOUT`, `ROBOT_SERVO_OVERCURRENT`, `ROBOT_SERVO_STALL` are shown both in the viewport warning list and Problem diagnostics.

### Circuit integration

- `dc-supply` and `battery-9v` accept `outputResistance` (Ω); `battery-cell` accepts `internalResistance` (Ω). Any non-zero value solves as an ideal source behind a series resistor, so terminal voltage drops with total load current (including existing motor loads and servo demand) and multiple sources share current naturally. Resistance `0` keeps the existing ideal behavior and source-conflict diagnostics unchanged.
- Servo current demand enters the DC solve as a current branch; `DeviceRuntime` low-pass filters current changes (80 ms) so droop/brownout recovery is stable. Existing motor/driver and battery behavior is unchanged.
- `DeviceRuntime` reports actual terminal voltage/current and status on SG90/MG996R and legacy `servo` components; the selected-component Simulation State panel shows the live readings.

### Sensor feedback

- An AS5600 magnetic encoder component can be bound to any robot joint (`sensors` in the robot model). The live physical joint angle (normalized to `[0, 360)`) is written to the component's `angleDeg` property through a silent live project override; the existing AS5600 model exposes it as analog `OUT` (`angle/360`) and I2C angle registers. No history entries or saves are created for live changes.
- Wire the AS5600 `VCC` to a 3.3 V rail, `GND` to ground, and `OUT` to an analog input (or wire I2C with pull-ups) and read the real joint angle in the sketch. Closed-loop demo: elbow encoder on `A0`, 75° setpoint; the sketch commands `75 + (75 - measured)/2`, relying on the physical angle feedback to settle (a stuck 90° sensor would settle near 60° instead).
- The Robot Inspector Feedback section adds/removes bindings as one validated Undo step; sensor labels and current bindings appear in the 3D physics panel.

### Demo lab and reproducible scenarios

Dev route `http://localhost:3100/lab/phase8?scenario=<name>` (dev only; production returns 404):

| Scenario | Setup | Expected |
|---|---|---|
| `weak` | 3-DOF lift sketch, 4.5 V supply with 1.2 Ω output resistance | Voltage sags, warnings show weak supply then brownout (torque removed), arm sags; repeated warning state changes |
| `strong` | Same lift sketch, 6 V supply with 0.05 Ω | Reaches 20° elbow / 0° shoulder with no warnings, supply ~5.98 V |
| `stall` | 4 kg forearm load, 6 V supply | Shoulder and elbow saturate at ~1.06 N·m, draw 2.5 A, sag supply to ~5.75 V, show over-current + stall warnings after 0.25 s |
| `closed-loop` | AS5600 on elbow, feedback sketch | Elbow converges to 75.3°; sensor angle mirrors live joint; analog output ≈0.209; firmware feedback loop closes |

### Phase 8 verification (2026-12-31)

| Check | Result |
|---|---|
| `npx tsc --noEmit` | Pass |
| `npm run lint` | Pass |
| `npm run build` | Pass (after Next.js upgrade-reminder retry) |
| `npm test` | Pass - **857 tests, 0 failures** |
| Pure electrical tests | Pass - voltage scaling, weak taper, brownout floor, no-load/holding/stall current, stall duration + release, brownout latch/recovery, over-current, supply resolution, immutable tracker |
| Headless MuJoCo + circuit integration tests (`electrical-sim.test.ts`) | Pass - all four gate scenarios with real MuJoCo + `MultiBoardSimulator` stepping, plus torque/speed drive scaling and servo power-off current zeroing |
| Browser QA (Chromium 826x670, four `/lab/phase8` scenarios) | Pass - weak: brownout warnings + chart; strong: reaches 20.1°, 0 warnings, 5.98 V; stall: shoulder/elbow stalled at 2.50 A, 4 warnings, 5.75 V; closed-loop: elbow 75.3°, AS5600 75.3°, analog 0.2092, feedback label shown |
| Sensor binding UI | Pass - removed and re-bound Elbow to Elbow angle sensor through inspector; one-Undo enabled; rerun converged again to 75.3°; notice text shown |
| Layout / cleanup | Pass - no horizontal overflow (`body 826=826`, physics panel 127=127, inspector 109=109, joint panel 139=139, chart 123=123); no localStorage writes during live sensor run; leaving the 3D tab clears electrical state/debug API, restores sensor property to 90°, and leaves no robot DOM |
| Network / console | Expected dev-lab only: `/api/ai/usage` 401, Supabase project save 401, `/api/compile`, Next.js chunks; no unexpected endpoints or robot errors |
| Evidence | `work/robotics-verification/phase8-electrical/` - 6 screenshots and `browser-qa.json` (gitignored) |

### Phase 8 notes and limits

- The electrical model is a deterministic lumped model, not a motor datasheet simulation: voltage scales torque/speed linearly with a brownout taper; current uses rated no-load/holding/stall values; no temperature, inductance, back-EMF transients, or battery chemistry beyond the existing cell model.
- Supply resistance defaults to `0` on existing components for backward compatibility; set `outputResistance`/`internalResistance` (or use the Phase 8 lab) to model weak battery/regulator supplies.
- Only AS5600 magnetic encoders are supported as robot feedback sensors today; I2C angle reads require the existing I2C pull-up wiring, while analog `OUT` needs only power, ground, and one analog pin.
- Changing robot model bindings commits to history and can pause/reset the circuit/robot simulation (existing commit behavior); press Run simulation again after re-binding.
- Next.js `16.4.0` security upgrade recommendation remains pending user decision.

### Rendering performance pass (2026-12-31)

**Measured problem** (Chromium 826×670, generated 10-component 3-DOF arm controller, simulation running, dev server):
- 3D Robot view: ~15 FPS (avg 67.6 ms/frame, 9 long tasks in 3 s) had been observed before the fixes; after the first fixes ~25 FPS remained until the remaining work.
- Schematic view: ~36.5 FPS with 34 long tasks >50 ms in 3 s.

**Causes and fixes**
- `MultiBoardSimulator.advance()` already solves the circuit internally, but Studio also ran `solveCircuit` + `applyCircuitState` every rAF, doubling DC work and publishing twice per frame. Removed the external solve; one `simulator.advance()` per tick.
- Studio re-rendered the whole editor on every 60 Hz simulator publish. Snapshot UI updates are now throttled to ~20 Hz (`UI_SNAPSHOT_INTERVAL_MS = 50`) while status changes and paused/step states flush immediately. Simulation physics/circuit stepping remains 60 Hz.
- Collapsed side panels previously kept their contents mounted under CSS. Content is now omitted from the tree while minimized (mobile overlays still render it on open).
- Heavy static/visual subtrees are cached instead of rebuilt per tick: palette list (`partsList` memo + ref-backed `addPart`), code editor (`codeEditor` memo), wire nodes (`wireNodes` memo), schematic component nodes (`memo` with custom comparator + ref-backed interaction handlers), and robot pot input rows (`RobotPotInputs` memo with stable handler wrappers and `useCallback` toggle).
- Electrical telemetry previously triggered a Studio render every 50 ms even when drive scaling/warnings were unchanged. Studio now updates electrical state only when the drive-scale/warning signature changes; the viewport evaluates live readings itself from supplies + worker telemetry (`liveElectrical`) for overlays/chart, and Studio keeps the latest result for debug/loads/sensor feedback.
- Development React Strict Mode double-invoked every render in this render-heavy editor; disabled via `reactStrictMode: false` in `next.config.ts` (production never double-renders).

**Measured result** (same browser/project, both side panels expanded):
- 3D Robot running: **~116-120 FPS**, avg ~8.3-8.6 ms/frame, p95 ~14 ms, 0 long tasks in 2.5-3 s, physics ~1000-1040 steps/s.
- Schematic running (10 components, 18 wires): **~121 FPS**, avg 8.25 ms/frame, p95 13.9 ms, 0 long tasks in 3 s.
- Verified pot dial interaction, closed-loop AS5600 scenario (75.3° arm / 75.3° sensor / 0.2092 analog), weak-supply viewport warning list (weak supply + brownout live), and 3D robot motion after the optimizations.

### Joint placement fix (2026-12-31)

- **Bug:** a generated 3-DOF arm had its shoulder joint at `z = 0.05` while the turret U-bracket (height `0.06` centered at `z = 0.005`) only reached `z = 0.035`, leaving a 1.5 cm visible air gap. The previous 3 cm parent/child geometry tolerance accepted it, so MuJoCo held the arm together across the gap and it appeared to levitate.
- **Fix:** `lib/robotics/ai/validate.ts` now uses a 3 mm joint/geometry contact tolerance and deterministically snaps small gaps (≤45 mm) to the nearest parent AABB point or shifts child geometry to meet its joint frame, returning a warning. Larger gaps remain validation errors for the repair loop. Input robots are cloned before snapping.
- **Root grounding auto-repair:** generated robots whose root link sinks or floats by 5 mm–50 mm are rigidly shifted (root parts, root center of mass, and joints attached to the root) so the base rests on `z = 0`, with a warning. Larger grounding errors still fail validation. A live 4-DOF prompt initially failed because the base was 1 cm below ground; after this fix the retry produced a validated 5-link / 4-joint arm with gripper and no floating gap.
- **Guidance:** `lib/robotics/ai/design.ts` now states that brackets are centered on their origin (`height h` spans `z ± h/2`, `depth d` spans `y ± d/2`), while links span `z = 0..length`, and requires joint origins exactly on the parent surface; geometry repair instructions repeat the bracket-centering rule.
- Existing dev project corrected: shoulder origin `[0, 0, 0.05]` → `[0, 0, 0.035]`; the arm now visibly seats on the turret bracket.

## Phase log

- **Phase 0 — 2026-12-31:** baseline cleaned, security payload removed, type-check/lint/build/714 tests pass.
- **Phase 1 — 2026-12-31:** MuJoCo WASM + Web Worker + Three.js lab proof passes headless and browser verification; 719 tests pass.
- **Phase 2 — 2026-12-31:** robot schema, physical derivation, deterministic MJCF compiler, three reference fixtures, and project integration complete; 749 tests pass.
- **Phase 3 — 2026-12-31:** static 3D Robot tab, procedural mechanical visuals, joint hardware, Studio view switch, dev fixture gallery, and browser/home-pose verification complete; 750 tests pass. Ready for Gate 3 review.
- **Phase 4 — 2026-12-31:** live MuJoCo physics worker, pure servo controller, flat world-pose rendering, physics/joint controls, mass/torque editing with recompile+reset, lifecycle cleanup, production CSP WebAssembly support, and headless/browser/production-performance verification complete; 762 tests pass. Ready for Gate 4 review.
- **Phase 5 — 2026-12-31:** binding resolver, demo 3-servo/3-pot project, shared circuit+physics lifecycle and playback speed, per-joint torque gating, silent live pot updates, schematic pot dial + 3D Inputs overlay fast paths, single-Undo/cancel behavior, layout and regression verification complete; 775 tests pass. Ready for Gate 5 review.
- **Phase 6 — 2026-12-31:** AI robot decision rules, mechanical-only prompt + per-kind schema, deterministic validator + headless MuJoCo probe, 3-attempt repair loop, route integration with usage/retry/isolation, live 3-prompt candidate verification, Studio browser smoke, responsive/bindings fixes, and regression tests complete; 817 tests pass. Gate 6 approved.
- **Phase 6B — 2026-12-31:** live prompt QA across 3 core prompts and 6 edge cases; fixed negative part constraints, redundant edit wire-removal handling, and generic-servo schematic horn sync; full browser/headless/screenshot evidence recorded; 820 tests pass. Gate 6B approved.
- **Phase 7 — 2026-12-31:** robot inspector (material/mass/friction, limits/home/damping, servo model/torque/speed with one-Undo commits), MJCF/URDF+mesh/ROS 2 package exports with valid structure, size-limited URDF zip import with clear unsupported-construct errors, deterministic headless MuJoCo CLI, and documentation/browser/independent verification complete; 840 tests pass. Gate 7 approved.
- **Phase 8 — 2026-12-31:** voltage-dependent servo torque/speed, load-dependent current, Thevenin supply droop, brownout holdoff, stall/over-current detection and warnings, live angle/target/torque/current/voltage chart, AS5600 joint feedback bindings + closed-loop sketch, four reproducible scenarios, and headless/browser verification complete; 857 tests pass. Ready for Gate 8 review.
- **Performance pass — 2026-12-31:** single simulator solve/publish per frame, 20 Hz UI snapshot throttle, conditional panel content, memoized palette/editor/schematic/pot subtrees, warning/scale-signature electrical state updates with viewport-local live readings, and dev Strict Mode disabled; 3D Robot ~116-120 FPS and Schematic ~121 FPS with expanded panels and simulation running; 859 tests pass at that point.
- **Joint placement fix — 2026-12-31:** tightened generated-robot parent/child geometry contact to 3 mm, auto-snap small joint/child gaps and small root-ground offsets with warnings, clarified bracket centering in generation/repair guidance, and corrected the floating generated shoulder origin; live 4-DOF arm + gripper prompt generated and simulated successfully; 861 tests pass.
- **Reference-based robot design pass — 2026-12-31:** grounded arm archetypes and guidance in MeArm, Dobot Magician, EEZYbotARM Mk2, and industrial 6-axis references; link width now spans the swing plane with rendered bearing hubs; clevis brackets auto-align to the pitch axis; disconnected link parts are rejected; reference fixtures updated; live 4-DOF prompt produced a validated seated desktop arm running ~1000 steps/s; 862 tests pass.
- **Base collision layer — 2026-12-31:** fixed arms passing through the base plate without restricting joint limits; root/base geoms collide with non-adjacent arm links while the waist child stays excluded; full original ranges retained; 863 tests pass.
- **Actuated gripper — 2026-12-31:** gripper parts can bind a spare circuit servo through `actuator` (closed/open angle mapping); Studio/Viewport drives separate jaw groups from the live servo angle, validator enforces one binding per servo across joints and grippers, generation prompt/schema supports a 5th gripper servo, and a live 5-servo prompt produced a working open/close gripper (0.111↔0.889 opening); 866 tests pass.
- **Phase 9A Robot Kit v2 — 2026-12-31:** raised link/joint/part caps, added continuous + prismatic joints (with linear actuator mapping), wheel/rod/rail parts, branched trees + multi-leaf grippers, updated AI schema/prompt/archetypes, proof fixtures Cartesian gantry/SCARA/twin-arm turret + gallery, live Cartesian gantry prompt + 874 tests pass. Gate 9A passed after semantic rail validation + visual re-verification (875 tests).
- **Phase 9B drivetrains/mobile (part 1) — 2026-12-31:** free-root mobile robots (`mobile: true` + free joint), DC motor drivetrain bindings (direction/speed from circuit motor states → wheel velocity targets), velocity controller, rover fixtures (2WD caster + 4WD) and gallery, mobile tests; 880 tests pass. Remaining 9B: props + physical gripper jaws.

### Base collision layer (2026-12-31)

- **Bug:** the generated 4-DOF desktop arm could fold its forearm/gripper down through the base plate at extreme shoulder/elbow combinations because robot-robot collisions were disabled.
- **Fix:** `lib/robotics/compiler.ts` gives fixed root (base) geoms `contype=3 conaffinity=3` while other robot links stay `2/1`, so non-adjacent arm links collide with the base (and floor) but moving links do not collide with each other or with clevis hub overlaps. The first moving link (root joint child, e.g. the turret) is excluded via `<contact><exclude>` so waist rotation stays friction-free on its bearing.
- **Ranges kept:** joint ranges were not reduced. An initial pass narrowed desktop shoulder/elbow defaults and rejected ranges that collided; that was reverted at user request. Reference fixtures keep shoulder `[-100,100]` / elbow `[-10,140]` and generated arms keep their full requested travel. When the arm reaches a pose that intersects the base or floor, MuJoCo contact stops it at the surface (with expected servo load/contact warnings while it pushes) instead of passing through.
- **Live verification:** restored the generated "4-DOF Desktop Robot Arm" to full shoulder `[-90,90]` / elbow `[-10,140]`; over repeated sweeps the arm now makes physical contact with the base at folded poses (`contacts >= 1`, no pass-through) and runs at ~1000 physics steps/s. Full suite: **863 tests**; `tsc`, `eslint`, build pass.

### Reference-based arm design pass (2026-12-31)

- **References studied:** MeArm (open-source 4-DOF acrylic arm: layered plate base, side-plate shoulder tower, ~80 mm pivots, compact claw), Dobot Magician (4-DOF desktop arm: 158 mm footprint, ~130 mm base pedestal, ~135/147 mm links, wrist flange), EEZYbotARM Mk2 (4-axis 3D-printed arm with slewing yaw, shoulder/elbow levers, ~253 mm reach), and ABB IRB/KUKA KR-class 6-axis industrial arms (pedestal, waist, offset shoulder yoke, elbow, forearm, spherical wrist, flange).
- **Prompt and design guidance:** `lib/robotics/ai/design.ts` now carries real-world reference designs plus a concrete reference 4-DOF desktop-arm recipe (base/turret dimensions, clevis orientation, shoulder pivot inside the ears, link beam width/thickness, elbow/wrist/gripper sizes) and a 6-axis industrial archetype. Repair guidance calls out disconnected parts and misoriented clevis brackets.
- **Mechanical part realism:** `link` width now runs along X (in the arm swing plane) and thickness along Y (the pivot axis); the Three.js link builder draws circular bearing hubs with steel caps at both ends. Existing generated and fixture links gain proper beam depth without schema changes.
- **Validator hardening:** `alignClevisBrackets` rotates clean U/pan-tilt brackets at horizontal joints so their ears flank the pivot axis (for example `[0,0,90]` for a `[0,1,0]` shoulder); `linkConnectivityIssues` rejects disconnected parts inside a single link. Both work on cloned robots and return warnings/issues through the existing repair loop.
- **Reference fixtures:** `ARM_3DOF` and `ARM_4DOF_GRIPPER` now use a slewing disc + rotated shoulder clevis with the pivot inside the ears, wide flanged link beams, a compact wrist flange/gripper, and a true wrist-roll axis `[0,0,1]` for the 4-DOF arm.
- **Live verification:** repeated the prompt "Create a 4-DOF robot arm with 4 servos and a gripper."; the model produced "4-DOF Desktop Robot Arm" (5 links / 4 joints) with a 180×160 mm plate base, 42 mm slewing disc, rotated U-bracket clevis at `[0,0,90]`, shoulder pivot at `z = 0.04` inside the clevis, 140/120 mm wide beams, and compact wrist flange + gripper. It loaded in 3D Robot view, ran at ~1000 physics steps/s with zero problems, and showed no floating parts. Full suite: **862 tests**.

### Actuated gripper (2026-12-31)

- **Schema:** `gripper` parts accept an optional `actuator: { componentId, servoModel?, closedAngleDeg?, openAngleDeg? }` (defaults 0°/180°). Gripper actuators share the circuit servo pool with joint actuators: every supplied servo must be bound exactly once across joints and grippers, and a component cannot drive both. Static grippers (no `actuator`) keep the old contract where robot joints equal servos.
- **Bindings + 3D rendering:** `resolveRobotJointDrives` now also resolves gripper servo bindings into `grippers` / `gripperDrives` with a 0..1 `openFraction`; Studio passes these to `RobotViewport`, which slides both gripper jaw groups along ±Y from the live servo angle. `createGripperLocalGroup` restructured the jaws into separate movable groups. `window.__cirkitraRobotViewport.getGripperOpenFractions()` exposes the live fraction in dev for verification.
- **Generation:** prompt/schema guidance explains when to bind a spare servo to the gripper (for example 4 arm joints + 1 gripper servo = 5 servos) and includes `actuator` in the gripper JSON schema with the supplied servo IDs enumerated; repair instructions cover gripper actuator bindings. Validator accepts actuated grippers in the servo-count equality.
- **Live verification:** prompt "Create a 4-DOF robot arm with 5 servos: 4 arm joints and 1 servo that opens and closes the gripper." generated a 5-servo "5-Servo Robot Arm" project with a "4-DOF Desktop Arm with Gripper" robot: 4 joints bound to `servo1..servo4` and the gripper bound to `servo5` (`closedAngleDeg: 0`, `openAngleDeg: 180`). The generated sketch was edited to sweep `servoGripper` 20→160; in the browser the live opening fraction moved 0.111 ↔ 0.889 and closed/open jaw screenshots were captured at ~1000 physics steps/s. Full suite: **866 tests**; `tsc`, `eslint`, build pass.
- **Limits:** jaw motion is a kinematic 3D animation driven by the bound servo; jaws do not yet have a MuJoCo DoF/collision body or physical grasping, and gripper servo electrical current is not yet folded into the Phase 8 load model (the servo still shows in the circuit/sketch and binding status).

### Phase 9A — Robot Kit v2 foundations (2026-12-31)

- **Caps:** links 12 → 30, joints 10 → 24, parts per link 16 → 24, total parts 80 → 200; AI generator schema limits match (`ROBOT_MAX_LINKS = 30`, `ROBOT_MAX_JOINTS = 24`).
- **Joint types:** `revolute` (existing), `continuous` (unbounded rotation, no limits, homeDeg), `prismatic` (linear travel `{minMeters,maxMeters}` + `homeMeters`). Prismatic servo actuators use `metersPerDeg` (default 0.001) and optional `offsetMeters`; `direction` + servo angle map to linear travel. `continuous` compiles as unlimited hinge; `prismatic` compiles as MuJoCo slide joint with linear PD force controller (`servoControlForce`). Simulation snapshots/buffers carry prismatic position/target/velocity; viewport displays linear targets in mm and prisms in the joints readout.
- **New mechanical parts:** `wheel` (radius, width, tread street/offroad, hub none/standard), `rod` (length, radius), `rail` (length, width, height), with collision primitives, derived mass/inertia, and Three.js renderers. Wheels use cylinder axis Z (rotate `[90,0,0]` for Y-axle wheels); powered wheel binding comes in 9B.
- **Branches and grippers:** multiple child joints per parent are supported and tested; gripper validation now allows one gripper per leaf link (so twin-arm/branched robots work), still rejecting multiple grippers on one link or non-leaf grippers.
- **AI generation:** prompt/catalog/field contract/output schema include the new parts and joint types; archetypes added for Cartesian gantry and SCARA; repair instructions updated for continuous/prismatic fields and prismatic actuators.
- **Proof fixtures + gallery:** `CARTESIAN_3DOF` (3 prismatic axes), `SCARA_4DOF` (2 planar revolute + prismatic Z + wrist roll), `TWIN_ARM_TURRET` (branched two-arm tree), plus `CONTINUOUS_TURNTABLE` test fixture. `/lab/robot` gallery shows the three proof fixtures.
- **Semantic layout validation:** `validate.ts` now checks every rail part on a prismatic joint's parent link against the joint axis (`dot ≥ 0.95`) and rejects misaligned rails with a repair issue (X rails `[0,90,0]`, Y rails `[90,0,0]`, Z rails `[0,0,0]`); regression test covers the vertical-rail Cartesian gantry.
- **Live verification:** prompt "Create a 3-axis Cartesian gantry robot with 3 servos." generated "3-Axis Cartesian Gantry Robot" / "Cartesian 3-Axis Gantry" with 3 prismatic slide joints (`servoX/Y/Z`, meters-per-degree mapping, 4 links), loaded in 3D Robot view and ran at ~1000 physics steps/s with 0 contacts and no rendering errors. First visual review found rails were left vertical because `rail` extends +Z by default; design guidance/archetype and repair instructions now require rail orientation matching the prismatic axis (X `[0,90,0]`, Y `[90,0,0]`, Z `[0,0,0]`), the semantic validator rejects misaligned rails, and a re-run of the live prompt generated horizontal X rails (`[0,90,0]`) and Y rails (`[90,0,0]`) verified visually in the 3D view (~1005 steps/s, 0 contacts). Note: an earlier prompt asking for 3 servos *and* a gripper failed validation after 4 attempts (duplicate servo binding: 3 servos cannot drive 3 arm joints plus an actuated gripper); use 4 servos for an actuated gripper on a 3-DOF machine.
- **Tests:** new `kit-v2.test.ts` covers parsing, geometry connectivity, compile/XML checks, physics probe, prismatic target tracking, SCARA Z motion, branched twin-arm independence, continuous spin past 360°, rail-orientation rejection, new part mass/inertia, and validation with matching circuits. Full suite: **875 tests**; `tsc`, `eslint`, build pass.

Gate 9A: reviewed and continued into Phase 9B. Phase 9B is in progress.

### Phase 9B — Drivetrains & mobile rovers (part 1, 2026-12-31)

- **Mobile robots:** `RoboticsProject.mobile?: boolean`; mobile robots compile a `<freejoint name="free_root"/>` on the root body and their root AABB must stay within 0–0.15 m above the ground (wheels carry the chassis). Keyframe includes the 7 free-root qpos values; hinge/continuous/prismatic joint qpos/dof indices are offset accordingly.
- **DC motor drivetrain bindings:** `RobotJointActuator.drive?: "servo" | "dcMotor"`; DC-motor joints bind a circuit `dc-motor` component (driven through H-bridge drivers), resolve `forward/reverse/brake/coast` + `speed` from simulator component states, and emit a `targetVelocityDegPerSec` drive instead of a servo angle. Motor joints do not consume servo-component bindings; duplicate motor bindings are rejected; validation accepts servo-less motor circuits for rovers.
- **Simulation/UI plumbing:** `servoVelocityTorque` velocity controller in the physics session; `RobotJointDriveInput`/client protocol/viewport drives carry `targetVelocityDegPerSec`; simulation step drives wheel joints in velocity mode when present.
- **Proof fixtures + gallery:** `ROVER_2WD` (two driven wheels + low-friction caster + free chassis) and `ROVER_4WD` (four driven wheels, skid-steer); both added to `/lab/robot` gallery. Visual inspection confirmed wheels seated on the floor, chassis level, caster attached.
- **Tests:** `mobile.test.ts` covers rover parsing/freejoint keyframes, DC motor binding states (forward/reverse/coast/unpowered), straight + differential-turn motion, 4WD straight drive, generator-contract validation with DC-motor circuits (and wrong-type component rejection). Full suite: **880 tests** expected after inclusion.
- **Tests (part 1):** `mobile.test.ts` covers rover parsing/freejoint keyframes, DC motor binding states (forward/reverse/coast/unpowered), straight + differential-turn motion, wall stall, battery droop/brownout derating, wheel semantic repair/rejection, 4WD straight drive, and generator-contract validation with DC-motor circuits.

### Phase 9B - Props, physical grippers & stepper bindings (part 2, 2026-12-31)

- **Props:** `RoboticsProject.props?: RobotProp[]` (max 24) supports `box` (`size`), `cylinder` (`radius`,`height`), and `sphere` (`radius`) world objects with `position` (center, resting on z=0 validated), optional `rotationDeg`, `massKg`, `friction`, `material`, and `fixed: true` (welded obstacle) vs free body. Compiler emits explicit inertias (because `inertiafromgeom=false`), free joints for movable props, world collision layer `contype=2 conaffinity=3` (collides with robot, floor, base, and other props), and includes free prop poses in the home keyframe after the robot qpos block. Metadata carries `props`; simulation exposes `writePropPoseBuffer` and `snapshot.props`; worker sends `propPoseBuffer`; viewport renders props (shape-colored meshes, fixed obstacles slate) and updates them from physics; debug API adds `getPropWorldPoses()`.
- **Physical grippers (replaces kinematic-only jaw animation):** an actuated `gripper` part compiles as the palm on the parent link plus two child jaw bodies that slide along the part-local +/-Y axis (`slide` joints `0..jawTravel`, one motor per jaw) on the robot collision layer. Jaw bodies carry inertial mass and jaw/box geoms with gripper friction (`1.1`), so jaws physically collide with props, the fixed base, and the floor; static grippers (no `actuator`) remain rigid palm + jaws on the parent link. Jaw closing force per jaw = `servo.maxTorqueNm / 0.012 m` (SG90 15 N, MG996R ~77 N, generic 125 N) driven by `servoControlForce` with a linear speed limiter; jaws stall at the target or on first contact (pinching a block, base, or floor). Metadata `grippers` lists jaw body/joint/qpos/dof/motor indices, travel and force limit. Simulation accepts `gripperDrives` (`openFraction` 0..1, `enabled`, optional `torqueScale`/`speedScale`), writes `gripperStateBuffer` (`openFraction,targetFraction,jawForceN,enabled`), exposes `snapshot.grippers`, and resets to open jaws. Worker/protocol add `setGripperDrives` + `gripperStateBuffer`; viewport jaws now follow the **measured physical open fraction** (circuit drives are only a pre-physics fallback), debug API adds `getGripperStates()`. Existing actuated-gripper projects (for example 5-servo 4-DOF arms) use the same schema and become physical automatically; static-gripper projects are unchanged.
- **Stepper bindings:** `RobotJointActuator.drive` now supports `"stepper"` in addition to `"servo"` and `"dcMotor"`. Stepper joints bind circuit stepper motors (`stepper-28byj-48`, `bipolar-stepper-motor`, `nema17-stepper-17hs4401s`); `bindings.ts` maps cumulative simulator step counts to joint targets (`steps * 360 / (stepsPerRevolution * microstep)`, unwrapped past 360 degrees) for continuous/revolute joints (with `offsetDeg = homeDeg` so zero steps hold home) and prismatic lead-screw axes (`metersPerDeg`). Unpowered/disconnected steppers emit inactive drives; duplicate stepper bindings are rejected; steppers are excluded from servo-count binding checks. Generator plumbing carries `motorComponents` and `stepperComponents` from `decideRoboticsStage` into the robot prompt and output-schema actuator enum; a `stepper-turntable` archetype and binding/repair guidance were added. Validation deterministically infers `drive: "stepper"`/`"dcMotor"` when a joint (omit-drive default) references a non-servo circuit component, with a warning.
- **Semantic wheel validation & repair:** `snapSmallJointGaps` no longer pulls wheel links into the chassis; `repairMobileWheelHeights` shifts wheel joints on a mobile root vertically by up to 0.08 m so the wheel centre sits at the wheel radius (warning recorded); `wheelLayoutIssues` rejects non-continuous wheel joints, non-horizontal wheel axles, wheel cylinder axes misaligned with the joint axis (e.g. unrotated `rotationDeg [0,0,0]` wheels), and mobile wheels whose bottom is not within 5 mm of z=0; for wheel child links the geometry check now requires the wheel geometry itself to touch/overlap the chassis rather than the axle centre to lie inside the chassis. The `rover-2wd` archetype now gives the exact raised-chassis recipe (plate centre z=wheelRadius+0.007, caster foot + standoff to z=0, wheel joints at `[x, +/-halfWidth, wheelRadius]`).
- **Proof fixtures + gallery:** `GRIPPER_GRASP_TEST` (press frame with horizontal rail, vertical prismatic lift carriage, downward-facing gripper rotated 180 deg about X, and a 0.04 kg block prop seated on the floor) and `MOBILE_MANIPULATOR` (2WD rover chassis + 3-DOF arm with physical gripper) added to `PHASE9B_FIXTURES` and the `/lab/robot` gallery. The dev gallery gained Pause/Run, a "Play grasp demo" sequence for the grasp fixture (close on block -> lift/hold -> release -> lower), and Drive forward/reverse/spin buttons for DC-motor rovers, plus a mobile-only camera follow and larger deck so driving stays framed.
- **Visual verification (personally inspected screenshots, `/lab/robot` and Studio):**
  - 2WD Rover: raised plastic chassis with top electronics plate, two black wheels seated on the floor, small caster foot + brass standoff at the front; driving forward kept the rover framed (camera follow) with wheels spinning ~411 deg; spin turn yawed the chassis (+1.33 rad) as expected; ~1000 steps/s.
  - Grasp Test: press frame, lifted carriage, hanging gripper and orange block all seated; play-demo captured closed-on-block (openFraction 0.608, jaw force 4.56 N, target 0), lifted (carriage z ~0.190 m, block z ~0.061 m held between jaws), and released (block back at z~0.015 m, jaws 1.0) with ~1000 steps/s.
  - Mobile Manipulator: rover chassis + turret/bracket + vertical upper arm + forward forearm + physical gripper all seated; driving forward moved the chassis ~0.235 m while wheels turned 411 deg and the arm stayed in pose, kept framed by camera follow.
  - Stepper turntable: base plate + four rubber feet + centre rod + toothed turntable disc + top fixture plate; runs at ~550 steps/s with joint status Active, angle tracking target (311.1 vs 309.0 deg), 0.10 A at 5 V.
- **Live prompts:**
  - "Create a 2WD rover robot with two DC motors and an H-bridge driver." (first run) generated an L293D + 2 DC motor circuit and a mobile 2WD robot, but semantic audit found the wheel joints at z=0.0075 (wheels 27.5 mm under the floor) and the validator had snapped them inward; fixed via wheel repair/layout validation and the exact rover archetype.
  - "Create a 2WD rover robot with two DC motors and an L293D driver." (re-run) generated the exact recipe: chassis plate `origin z=0.042`, caster foot `z=0.004` + standoff `z=0.0215`, wheels at `[-0.04, +/-0.1, 0.035]` radius 0.035 rotation `[90,0,0]`, continuous joints bound to `motor1`/`motor2` via `drive: "dcMotor"`, `mobile: true`, with no repair warnings. Studio 3D Robot view: Run simulation + Play moved the chassis 0.694 -> 1.345 m in 3.2 s (wheels 2236.6 deg) with 0-5 contacts and ~1000 steps/s.
  - "Create a stepper turntable robot with a 28BYJ-48 stepper motor and a ULN2003 driver." (first run) generated the circuit but failed robot validation 4 times because the generated joint omitted `drive` and was treated as a servo on a servo-less circuit; added deterministic non-servo drive inference. Re-run succeeded with warning `Set joint "turntable_joint" actuator.drive to "stepper" ...`, generating base plate/feet/rod + toothed turntable + top plate with a continuous `turntable_joint` bound to `motor`.
- **Tests:** new `gripper.test.ts` (prop schema validation, jaw body/motor compilation, static gripper rigidity, prop keyframes/fixed props, close-lift-release block grasp, disabled-jaw zero force + reset restoration, mobile manipulator drive/arm/gripper) and `stepper.test.ts` (stepper validation/inference, cumulative step-angle mapping, physics tracking); `mobile.test.ts` extended with wall stall, battery droop/brownout, and wheel repair/rejection; `decision.test.ts` covers DC-motor-only rover generation and stepper schema plumbing. Full suite: **892 tests**; `tsc`, `eslint`, production build pass.
- **Known remaining 9B gaps (resolved in "Phase 9 closure" below):** gripper servo current/stall/over-current and motor/stepper electrical models were completed in the closure pass; see the closure section for the implemented model and browser verification.

### Post-gate visual fix - gantry floating Z tool (2026-12-31)

- **Defect found in user check:** the live-generated gantry looked like the Z tool was flying at high Z. Root cause: `y_carriage` only had a flat plate and `z_tool` hovered 0-9 cm above it with nothing bridging the gap (the previous gate visual check only inspected the paused home pose, not the running sweep). The generated Z actuator also relied on the default 1.5 N linear force cap, which is below the tool carriage weight. A rotary clevis ring was also rendered at prismatic joint origins, adding a floating-looking part.
- **Fixes:** new `prismaticGuideIssues` validator requires the sliding child geometry to touch the parent (<= 2 mm gap) and overlap along the travel axis by >= 4 mm at min, home and max travel, with repair guidance and regression tests; `CARTESIAN_3DOF` now has a fixed vertical Z guide rail on `y_carriage` and exact rail-top joint origins; `GRIPPER_GRASP_TEST` gained a vertical guide column that the lift carriage overlaps at both limits; `SCARA_4DOF` quill lengthened to 0.09 m with travel limited to 0.07 m so it stays inside the forearm; gantry archetype updated with the exact guide rail recipe and `maxTorqueNm` guidance; `repairVerticalPrismaticForce` raises vertical prismatic actuator force caps above 2.2x the moving subtree weight (live gantry: `z_axis` 1.5 -> 9.0 N); viewport skips rotary joint hardware for prismatic joints.
- **Re-verification (running, not just home):** re-ran the live prompt "Create a 3-axis Cartesian gantry robot with 3 servos." Generated JSON now includes `y_carriage` vertical rail (length 0.13, width/height 0.022, rotationDeg [0,0,0]) and repaired `z_axis` force cap; ran the Live 3D physics sweep (~1005 steps/s, 0 contacts) and sampled travel 0 -> 0.083 -> 0.007 m. Personally inspected high-Z and low-Z running screenshots: the Z tool carriage rides on the vertical column and the column remains visible between the Y carriage and tool plate at every height (no floating tool, no stray clevis ring). Regression test rejects a gantry with the guide rail removed or shortened. Full suite: **893 tests**; `tsc`, `eslint`, build pass.

### Phase 9C - Closed-loop constraints & high-DOF articulated robots (2026-12-31/2027-01-01)

- **Constraint schema:** `RoboticsProject.constraints?: RobotConstraint[]` (max 32). Kinds:
  - `connect` / `ball`: point coincidence (spherical closure) between `linkA`/`linkB` with local `anchorA`/`anchorB`.
  - `hinge`: revolute closure with `anchorA`/`anchorB` + non-zero pin `axis` in `linkA` local frame.
  - `gear`: joint coupling `q(jointB) = offset + ratio * q(jointA)` in native units (degrees for angular joints, meters for prismatic); both joints must be the same kind. Enables gear/pulley/rack-pinion style couplings.
  - Schema validates ids, references, non-zero hinge axes, distinct links/joints. `kinematics.ts` adds pure forward kinematics (`computeLinkPoses`).
- **Validation (`constraintIssues`):** anchors must meet at the home pose and at the zero-joint reference pose (within 3 mm); failures suggest the exact `anchorB` computed from the home pose (`anchorB = R_B^T (worldPivot - pos_B)`). Gear relations must hold at home; issues suggest `offset = qB_home - ratio * qA_home`. Unactuated joints are allowed only as **passive loop joints** whose parent or child link participates in a closure constraint; servo binding counts ignore passive joints and non-servo drives.
- **Compiler:** emits `<equality>` elements: `connect`/`ball` -> one `<connect>`; `hinge` -> two `<connect>` elements separated by ±0.014 m along the pin axis (5-DOF pin); `gear` -> `<joint joint1=jointB joint2=jointA polycoef="[offset_rad_or_m, ratio, 0,0,0]">`. Constrained link pairs are added as `<exclude>` pairs in `<contact>`, alongside the existing base-bearing exclusions. Metadata gains `constraints` (equality names, world anchors, gear ratio/offset). Connect anchors rely on the zero-joint reference pose, so loop joints use home 0 (documented and validated).
- **URDF export:** closed loops are not representable in URDF; export writes an explanatory XML comment plus `omittedConstraints` in the embedded metadata while emitting the open tree with passive joints.
- **Proof fixtures + gallery:** `PARALLELOGRAM_ARM_4DOF` (4 servos: waist, shoulder, wrist roll, gripper; passive elbow and level-rod pivot; `tip_hinge` hinge closure; 4-bar keeps the forearm/tool level over the shoulder sweep) and `QUADRUPED_8DOF` (headless mobile body + four 2-joint legs, 8 servos, flush front sensor plate, no head/neck/face). Both added to `/lab/robot`; gallery gained **Sweep arm** (parallelogram: shoulder/waist/wrist sweep + gripper close/open) and **Show gait** (quadruped sequential leg-lift stepping).
- **AI generation:** output schema accepts `constraints`; added `parallelogram-arm` and `quadruped-8dof` reference archetypes; joint `actuator` is optional in the output schema so passive loop joints can omit it (validation still requires an actuator on non-loop joints); constraint repair guidance added; validation issues include computed `anchorB` hints.
- **Live prompt 1 - parallelogram arm:** "Create a parallelogram robot arm with 4 servos and a gripper."
  - Attempt 1 failed: duplicate servo binding because the joint output schema required `actuator` (the model had to bind a servo to the passive elbow); removed `actuator` from the schema `required` list.
  - Attempt 2 failed: closure anchors missed by 91.9 mm and a stray rod was placed on the turret; validation now computes the exact suggested `anchorB` from the home pose and the archetype explicitly lists the turret parts (no rod on turret).
  - Attempt 3 succeeded: "Parallelogram 4-DOF Robotic Arm" - 6 links, 5 joints (waist/shoulder/wrist_roll actuated, rod_pivot/elbow passive), `connect` constraint `parallelogram_closure` between `level_rod` (anchor [0,0,0.12]) and `forearm` (anchor [0.065,0,0]). Ran live in Studio 3D Robot view: ~1000 steps/s, 0 contacts, closure residual `0.0000` at every sample, forearm tool axis world-Z stayed 0 while waist/shoulder moved; personally inspected two running frames (waist/shoulder swept, upper arm + level rod connected to the horizontal forearm and gripper, no detached bars).
- **Live prompt 2 - headless quadruped:** "Create a headless quadruped robot with 8 servos."
  - Succeeded first try: "Headless Quadruped Robot" - 9 links, 8 joints, 8 servos; mobile body plate + flush front sensor plate, four 2-segment legs (hip + knee), rotationDeg [180,0,0], no head/neck/face. Ran live in Studio 3D Robot view: ~1000 steps/s, 4 contacts at rest, body level; during the generated servo sequence the quadruped stepped backward ~0.12 m with 2-4 contacts and stayed upright. Personally inspected idle and running screenshots: headless body, all four legs attached at hip/knee hubs with rubber feet on the floor.
- **Gallery visual QA (motion frames inspected):** Parallelogram Arm "Sweep arm": residual `0.0000`, forearm tool axis world-Z `0` at both sampled poses, upper arm + brass level rod + horizontal forearm visually connected; Quadruped 8-DOF "Show gait": body upright, contacts 2 during leg lifts, all legs attached.
- **Tests:** `constraints.test.ts` covers schema validation/reference errors, hinge compilation to twin connects + exclusions, parallelogram loop residual/level forearm across positive and negative shoulder sweeps, gear coupling physics + home validation, passive loop joint validation and anchor-mismatch rejection, quadruped validation/standing/gait stability, and headless fixture checks. Full suite: **900 tests**; `tsc`, `eslint`, build pass.
- **Deferred stretch fixtures at this point:** `DELTA_3DOF`, `STEWART_6DOF`, `HEXAPOD_12DOF` were still optional stretch items here; they are completed in the stretch-fixtures section at the bottom of this log. `ROBOT_HAND_3FINGER` was added in the Phase 9 closure pass below along with full-range attachment tests and motion QA.

### Phase 9D - Scenes, props & imported geometry (2027-01-01)

- **Mesh asset store & import:** `RoboticsProject.meshAssets` maps asset ids to quantized triangle-soup meshes (`encoding: "int16-base64"`, bounds + Int16 normalized vertices, max 16 assets, `MESH_LIMITS`: 2 MiB file, 1500 triangles / 4500 vertices). `mesh.ts` imports binary/ascii STL, OBJ (`v`/`f` triangulation), and minimal GLB (first mesh POSITION/indices accessor); STEP/STP and plain `.gltf` are rejected with explicit messages (`STEP import requires the isolated CAD converter, which is not enabled in this build`), and oversized/empty/malformed/too-many-triangle files throw clear limits errors.
- **`mesh` part kind:** `{ kind: "mesh", assetId, scale?, proxySize, proxyCenter? }`; collision and mass use a conservative box proxy (`proxySize`/`proxyCenter`) with material density while rendering decodes and displays the imported triangle mesh (`createPartGroup(part, { meshAssets })`). `buildMeshPartFromAsset` / `buildMeshSampleProject` helpers create grounded mesh parts; URDF export writes the imported mesh as STL (`buildMeshAssetStl`, triangle count preserved) instead of the box proxy. `IMPORTED_MESH_BRACKET` (OBJ L-bracket fixture) added to `/lab/robot`.
- **Multi-robot scenes:** `lib/robotics/scene.ts` defines `RoboticsScene` (`robots` 1..4 with `id`, `position`, `rotationDeg`, full `robot`; optional scene `props`). `safeParseRoboticsScene` validates each robot independently (one broken robot yields issues only under its own `$.robots[i].robot...` path); mobile free-root robots are explicitly rejected inside scenes for now. `sceneFromRobot` migrates a single-robot project to a one-robot scene.
- **Scene compilation & simulation:** `compileSceneToMjcf` prefixes every robot identifier (`robotId__...`), applies per-robot root transforms, assigns per-robot collision bits (2/4/8/16) with cross-robot/prop/floor affinities so robots collide with each other, props and floor but not themselves, combines contacts/equalities/actuators/keyframes and compiles scene props. Metadata exposes bodies (`robotId:linkId`), joints (`robotId:jointId`), grippers (`robotId:gripperKey`) and props. `RobotScenePhysicsSession` steps all robots + props; `resolveSceneJointDrives` resolves each robot independently and prefixes drive keys with `robotId:` so one broken robot does not disable the other.
- **Proof scene + dev lab:** `TWO_ARM_WORKCELL_SCENE` (two 3-DOF arms facing each other at x=±0.27, fixed workbench slab, free target block). `/lab/scene` renders the scene via `robot-scene.worker.ts` with **Reach prop** / **Retract** / Reset / Pause controls and debug pose API.
- **Visual QA (personally inspected frames):** Workcell at rest: two arm bases on the grid facing each other, grey fixed workbench behind, orange target block centered, 4 contacts, ~968-1000 steps/s. After **Reach prop**: both arms bend inward, grippers converge on and hold the orange block between them, contacts rise to 14, block z 0.020 -> 0.025, ~1036 steps/s, no detached parts; workbench fixed. Imported Mesh Bracket: actual L-bracket triangle mesh (base slab + upright, not the proxy box) seated on the floor at ~1024 steps/s.
- **Tests:** `mesh.test.ts` covers STL (binary/ascii), OBJ and GLB imports + quantized decode, security/size limits (STEP rejection, oversize, triangle cap, malformed), mesh part validation/compile/mass and URDF mesh STL export; `scene.test.ts` covers isolated validation errors, mobile rejection, migration, prefixed compile/layers/props, two-arm reach contacts + block pinch, and per-robot binding isolation. Full suite: **907 tests**; `tsc`, `eslint`, build pass.
- **Deferred / limitations (resolved in "Phase 9 closure" below):** STEP import, convex-hull proxy/mass override, worker mesh parsing, URDF mesh import, mobile robots in scenes, project scene migration, Studio 3D Scene view and combined scene export bundle were completed in the closure pass; GLB remains position/index only. Stretch fixtures were optional at this point and are completed in the final stretch-fixtures section.

### Phase 9E - Deterministic batch runner & CI (2027-01-01; policy playback removed)

- **Batch runner (`lib/robotics/batch.ts`):** versioned JSON batch spec (`jobs` 1..16, `steps` 1..20,000, spec <=512 KiB) with jobs referencing a built-in fixture (`ARM_3DOF`, `CARTESIAN_3DOF`, `GRIPPER_GRASP_TEST`, `QUADRUPED_8DOF`, `TWO_ARM_WORKCELL_SCENE`), an inline `robot`, or a `scene`. Jobs run headless with optional joint drives (`jointId` for robots, `robotId:jointId` for scenes) and gripper drives; each returns deterministic `fnv1a-<hex>` digest, pass/fail, contacts and final state. Job errors are isolated (`ok:false` + `error`) without aborting other jobs; invalid specs are rejected by `validateBatchSpec` with bounded paths.
- **CLI + CI:** `npm run robot-batch -- --spec <file> [--out <file>]` (`scripts/robot-batch.ts`; exit 0 all pass / 2 job failures / 1 input errors). Sample spec `examples/robot-batch.json` (arm hold, gantry move, grasp pinch, workcell reach) and `.github/workflows/robot-batch.yml` (npm ci, npm test, batch run, artifact upload).
- **Removed (not user-facing / speculative):** declarative ML policy playback (`/lab/policy`, `/api/robot/policy-rollout`, policy library/tests and policy batch jobs) was implemented as optional 9E scope and then removed after review because it had no training pipeline, no product UI integration, and added unused surface area.
- **Verification:** sample batch 4/4 jobs pass with identical in-process and CLI JSON; deterministic repeated runs and per-job error isolation covered by `batch.test.ts`; CLI bounds/exit codes checked. Full suite: **910 tests**; `tsc`, `eslint`, build pass. GitHub Actions workflow was validated via the same local commands and has not been executed on GitHub from this environment.

### Phase 9 closure - non-optional gap completion (2027-01-01)

This section supersedes the deferred/known-gap notes in the Phase 9B/9C/9D sections above for all non-optional plan items. Removed speculative policy playback remains out of scope; the three optional stretch fixtures (`DELTA_3DOF`, `STEWART_6DOF`, `HEXAPOD_12DOF`) were subsequently completed in the stretch-fixtures section at the bottom of this log.

#### 9B electrical completion

- **Gripper electrical monitor:** `evaluateRobotElectrical` now evaluates every actuated gripper part through its bound servo (`gripperActuatorKey`), mapping telemetry jaw force through `GRIPPER_JAW_LEVER_ARM_M` to servo torque and jaw motion to angular speed. Gripper readings expose `deviceKind: "gripper"` / `gripperKey` / `jawForceN`; warnings `ROBOT_GRIPPER_WEAK_SUPPLY`, `ROBOT_GRIPPER_BROWNOUT`, `ROBOT_GRIPPER_OVERCURRENT`, `ROBOT_GRIPPER_STALL` share the same brownout latch/stall duration pipeline. Gripper loads are pushed to the circuit `ServoSupplyLoad` path, so supply droop, total current, and circuit monitor state include jaws; Studio scales gripper jaw drives by the electrical torque/speed scale.
- **Physical pinch force reaches the limit:** gripper jaw controllers use `GRIPPER_JAW_POSITION_KP = 2400` N/m instead of the generic linear 500 gain. Blocked jaws now reach `jawForceLimitN` (SG90 15 N) and draw actual stall current instead of a fraction; the grasp fixture still stops on the block, lifts it, releases it, and returns to the floor.
- **DC motor & stepper models:** joint drives now have drive-specific electrical specs: DC motors derive no-load/stall current from the circuit component's `currentAtFullDrive` (stall = 4x full-drive, no-load = full-drive), steppers derive phase current from the component type (28BYJ-48 0.24 A, bipolar 1.0 A, NEMA17 1.2 A with holding/no-load/stall blends). Supply resolution attaches component type/rated current; `evaluateRobotElectrical` returns `motorLoads` (`MotorSupplyLoad`) mapped to the H-bridge supply/return pins via `resolveMotorSupplyChannel`, and stepper loads map to the ULN2003/A4988/TMC2209 supply pins via `resolveStepperDriverSupply`. `resolveRobotElectricalSupplies` reads battery/supply droop voltage through the driver supply net for motor/stepper joints and resolves gripper servo supplies. Simulator `setRobotMotorLoads` overrides derived motor loads; stepper driver loads use explicit supply pins in the power solver.
- **Tests & browser QA:** `electrical.test.ts` covers gripper jaw-force current, over-current/stall latch/brownout/weak supply, supply resolution from drooped batteries, gripper supplies, DC motor run/stall currents, stepper currents and driver load mapping; `gripper.test.ts` verifies blocked jaws reach the pinch force limit, hold while lifted, and release. Browser QA in Studio (`/lab/studio`, QA gripper project with GRIPPER_GRASP_TEST + two servos): running the sketch closed the jaws on the block; viewport showed `jawForceN 15`, `currentA 0.65`, status `stalled`, visible warnings "over-current 0.65 A at 15.00 N jaw force" and "stalled ... holding 15.00 N at 0.65 A", total current 0.710 A, Problems badge 2, and servo_jaws load status `stalled`.

#### 9C three-finger hand fixture

- **`ROBOT_HAND_3FINGER`** ("3-Finger Articulated Hand", `lib/robotics/fixtures.ts`): reference-grounded in BarrettHand BH8-280 (three fingers at 120 degrees, two phalanges each) and the Robotiq 3-Finger Adaptive Robot Gripper layout. Three fingers at 90/210/330 degrees each have a base hinge (`finger_*_base`, 0..15 deg) and distal hinge (`finger_*_tip`, 0..25 deg) on a shared palm mounted on the existing prismatic grasp lift stand (`lift`, 0..0.10 m) with a free rubber ball prop (`grasp_ball`, radius 0.022 m, mass 0.03 kg). Headless (no head/neck/face geometry); 8 links, 7 joints, 7 servo actuators, no special gripper primitive.
- **Gallery demo:** `/lab/robot` gained "3-Finger Hand" and "Play grasp demo" (open -> close on ball -> lift -> open/release -> lower).
- **Tests:** `constraints.test.ts` validates schema/7-joint compile, sweeps every finger joint through 0/mid/max and the lift through 0/0.05/0.10 m checking finite poses and <1e-4 m parent-child attachment residual, verifies blocked-jaw squeeze captures the ball, lifts it above 0.05 m centered between fingers, and releases it back to the floor, and asserts headless naming.
- **Visual QA (personally inspected frames, `/lab/robot`, side orbit):** open hand with three fingers attached at dark bearing hubs around the orange ball on the base; closed on ball (ball z 0.0317, fingers 0.0366); lifted hand (lift carriage z 0.1983 vs home 0.1500, ball z 0.0884 held between all three fingers, no detached links); released/lowered (ball back on base z 0.0217, fingers open, lift home). Physics ran ~1000 steps/s without console errors.

#### 9D scenes, mesh/STEP, URDF completion

- **STEP import:** added `occt-import-js@0.0.23` (`lib/robotics/step-import.ts`) behind the Node server route `POST /api/robot/import-step` (bounded JSON body, 1 MiB STEP / 2 MiB mesh caps, 5,000 ms wall budget, triangle/vertex caps via nested deflection retries, explicit ISO-10303-21 header and extension checks, WASM path resolved explicitly for bundled Next server modules). `importStepFile` exports the converted STL-style asset into the existing mesh asset store. Browser UI (`RobotInspector` -> "Import mesh (STL/OBJ/GLB/STEP)") runs STL/OBJ/GLB in a dedicated Web Worker (`app/robot-mesh.worker.ts` + `app/robot-mesh-import.ts`) and STEP through the server route, creating a grounded mesh robot; worker terminates in `finally` and enforces a 15 s timeout.
- **Mesh collision proxy & mass:** `lib/robotics/convex-hull.ts` implements a deterministic incremental 3D convex hull; `meshAssetCollisionProxy` produces a convex hull (capped at 256 vertices / 512 faces) emitted as a MuJoCo `<mesh vertex="...">` asset + `type="mesh"` geom, with deterministic AABB box fallback (`MIN_FALLBACK_PROXY_EXTENT_M = 0.001`) for degenerate/oversized hulls. Mesh part mass is material density x convex-hull volume (or explicit `massKg` override on the mesh part); link inertia uses the hull/bounding extents. Scene compiler prefixes mesh assets and geom mesh references.
- **URDF/ROS mesh round-trip:** mesh parts export visual and collision meshes (placement baked into link-local STL); URDF import now imports explicit mesh collisions (or visual-only mesh links) from archive `.stl/.obj/.glb` assets into `meshAssets`/mesh parts with origin/rotation, while primitive collision parts still round-trip as primitives. ROS 2 package export includes mesh files and round-trips. `IMPORTED_MESH_BRACKET` and a STEP sample (708 triangles) compile, simulate, export and re-import.
- **Scene completion:** mobile free-root robots are accepted in scenes; `compileSceneToMjcf` writes their scene position/rotation into free-root keyframe qpos, offsets following robots/props by 7 qpos / 6 DOF, and prefixes free joints/mesh assets. Scene collision layers include mobile chassis/wheels. `RobotScenePhysicsSession` handles continuous wheel targets. Legacy single-robot projects migrate to one-robot scenes during project validation (`roboticsScene` derived from `robotics` via `sceneFromRobot`), while keeping legacy `robotics` readable. Studio now parses `roboticsScene`, shows a "3D Scene" workspace tab rendering scenes through `app/robot-scene-viewport.tsx` (reusing `robot-scene.worker.ts`, mesh assets, scene drive resolution `robotId:jointId`, Play/Pause/Reset, dynamic camera fit, debug API), syncs robot edits into one-robot scenes, and passes the owning scene to the Inspector.
- **Scene bundle export:** `exportRoboticsSceneBundle` (`lib/robotics/scene-export.ts`) builds a deterministic ZIP with `scene.json` manifest (root transforms/props), `robots/<id>/` URDF + STL meshes, and `ros2/<id>/<package>/` ROS 2 description packages; `RobotInspector` has "Download scene bundle (.zip)".
- **Tests & browser QA:** `mesh.test.ts` adds convex hull volume/degenerate fallback, convex mesh compile/mass override, STEP conversion + route endpoint + MuJoCo simulation + URDF/ROS round-trip, and planar fallback; `scene.test.ts` adds mobile-in-scene compile/offset/drive/turn, mesh asset prefixing, deterministic scene export bundle contents; `project-integration.test.ts` adds migration/multi-robot scene round-trip validation. Browser QA: Studio `/lab/studio` imported a local STL (24 tris, mass 0.207684 kg) through the mesh worker and the sample STEP (708 tris, flanged shaft rendered) through `/api/robot/import-step` after the WASM path fix; migrated single-robot STEP project rendered in the 3D Scene tab; a two-arm scene project rendered in Studio 3D Scene with 8 robot link bodies, workbench + target block props, ~995-1000 steps/s, 12 contacts, and no detached parts.
- **Still limited (optional/out of stated plan):** GLB parsing remains POSITION + indices only (node transforms/materials/DRACO unsupported; use STL/OBJ/STEP for complex scenes); Studio has scene view/import/export but no multi-robot scene authoring/Inspector prop editor yet; GitHub Actions batch workflow was validated locally, not on GitHub from here. The three stretch fixtures were completed afterwards in the section below.
- **Verification at this milestone:** full suite **922 tests** pass (after final changes), `tsc --noEmit`, `eslint`, production build pass; `/lab/policy` returns 404.

### Stretch fixtures completion - `DELTA_3DOF`, `STEWART_6DOF`, `HEXAPOD_12DOF` (2027-01-01)

All three optional Phase 9 stretch proof fixtures are now implemented in `lib/robotics/fixtures.ts`, exported, included in `PHASE9C_FIXTURES`, wired into the `/lab/robot` gallery with demos, and covered by headless parse/compile/motion/attachment tests. They are proof fixtures (not AI generation archetypes or validator fixtures); the three existing validated archetypes remain unchanged.

- **`DELTA_3DOF` ("Delta 3-DOF Parallel Robot")** - reference-grounded in the Clavel Delta parallel robot and linear-drive Delta variants. Three active radial prismatic carriages (`carriage_a/b/c`, 0..0.05 m travel, generic servos at 100 Nm cap) drive three passive two-axis rod gimbals (`gimbal_*_a/b`) whose rods (`rod_a/b/c`) close on the translating platform through three `ball` constraints; the platform has a passive X/Y/Z prismatic suspension so it stays level. 13 links, 12 joints (3 servo actuators), 3 ball constraints. The overhead frame uses four corner columns so carriages clear the frame through the full 0..0.05 m travel (no range restriction).
- **`HEXAPOD_12DOF` ("Headless Hexapod 12-DOF")** - reference-grounded in RHex / Genghis / PhantomX-class hexapods: a low wide headless chassis (0.30 x 0.19 m plate with a flush front sensor plate, no head/neck/face) carrying six two-joint legs around the perimeter (hip + knee per leg, reuse of the quadruped leg geometry) with 12 servo actuators. 13 links, 12 joints, 12 servos, no constraints; mobile free root. Stable on six feet at rest and walks forward on the floor with an alternating-tripod gait: each tripod lifts (`knee -95 deg`), swings forward (`hip 22 deg`), lands, and sweeps back as stance (`hip 42 deg`, knee angles -67/-68 deg matched to keep planted feet at floor height) to drive the chassis +X.
- **`STEWART_6DOF` ("Stewart 6-DOF Hexapod Platform")** - reference-grounded in the Stewart-Gough 6-SPS motion platform: six linear leg servos (`leg_1_slide` .. `leg_6_slide`, +/-0.035 m extension from home) on passive yaw/pitch base gimbals, with five ball closures (`leg_2_closure` .. `leg_6_closure`) to the moving platform and a passive roll/pitch/yaw platform suspension at leg 1. 22 links, 21 joints (6 servo actuators), 5 ball constraints. Passive gimbals use home angle 0 and each leg's nominal length lives in the prismatic joint's static offset (with rotated rod part geometry), so the zero-joint reference pose equals the home pose and the closure anchors resolve exactly. Exported helper `stewartLegTargets(offset = [0,0,0], rotationDeg = [0,0,0])` solves the six linear extension targets (meters relative to home) for a platform center offset and XYZ tilt; `stewartLegTargets()` returns all zeros. Base/platform anchor geometry uses a paired 6-6 layout (base radius 0.18 m, platform radius 0.16 m, paired -30/+30 deg and 90/30 deg anchor sets, nominal platform height 0.198 m) tuned for well-conditioned motion with lightweight platform/leg parts (base remains a fixed heavy frame).
- **Gallery:** `/lab/robot` gained **Delta 3-DOF** with **Move platform** (raise all carriages 0.04 m -> differential -> mixed -> return home), **Hexapod 12-DOF** with **Walk forward** (two alternating-tripod stride cycles with front/back hip sweep and foot lift, then return to neutral stance after advancing ~0.18 m), and **Stewart 6-DOF** with **Raise & tilt platform** (home -> +0.02 m heave -> 6/-4 deg roll/pitch -> heave + 10 deg yaw -> home).
- **Tests:** `lib/robotics/constraints.test.ts` adds four tests:
  - parse/compile/DOF/servo/constraint counts and headless naming for all three fixtures;
  - Delta home stability plus full-range 0/0.025/0.05 m sweeps of every carriage with positive platform motion, zero collisions and closure residual < 5e-4 m;
  - Stewart home closure, +0.02 m heave raising the platform while remaining level, targeted roll/pitch tilt, targeted yaw rotation, and +/-0.03 m sweeps of all six legs with finite poses, closure residual < 1e-3 m and zero contacts;
  - Hexapod six-foot standing on the floor plus two full alternating-tripod walking cycles, asserting planted contacts at every phase end, upright body (max tilt < 0.2 rad), < 0.04 m lateral drift, and forward +X advance > 0.12 m.
- **Visual QA (personally inspected multiple motion frames in `/lab/robot`, Chromium, ~1000 steps/s, no console errors):**
  - Delta: home platform centered at z 0.250 m, 0 contacts, ~1000 steps/s; **Move platform** frames at raise (platform z 0.2642 m, 0 contacts), differential (platform [0.0206, 0, 0.2588], 0 contacts, 1031 steps/s), mixed ([+/-0.017, 0.010, 0.259], 0 contacts) and return home; all four corner columns clear the carriages, rods stay attached to gimbal and platform.
  - Stewart: home platform z ~0.1906 m, tilt 0.1 deg, 0 contacts, ~1000 steps/s; raised frame z 0.2104 m, tilt 0.18 deg, 0 contacts, 994 steps/s; tilt frame tilt 7.32 deg, yaw 2.84 deg, 0 contacts, 1030 steps/s; platform plate, brass hub, six barrels/pistons and base mounts stay visibly connected throughout.
  - Hexapod: home 6 foot contacts, body x 0.000 m, tilt 0.01 deg, ~1000 steps/s; **Walk forward** frames show the chassis advancing +X: 0.037 m mid-stride, 0.134 m during the second stride, finishing at 0.177 m in neutral stance with 6 contacts and 0.04 deg tilt (~994-1038 steps/s, 2-6 contacts during steps, transient tilt up to ~7 deg, no console errors); body stays in frame, all six legs attached, headless chassis.
- **Verification:** full suite **926 tests** pass, `tsc --noEmit`, `eslint`, and production build pass.

### 6-DOF robot-arm prompt fix (2027-01-01)

A live request "make a 6dof robot arm" previously produced a single-servo + LED demo circuit and no 3D robot. Root causes and fixes:

- **Component discovery:** `lib/circuit/discovery.ts` now recognizes robot-arm requests (`lib/circuit/robot-arm.ts`: `isRobotArmRequest`, `requestedRobotArmJointCount`, `requestedRobotArmServoCount`) and keeps only relevant parts (board, servo variant(s), explicitly requested parts, ground; no generic LED/resistor demo essentials unless requested). Named variants (`SG90 servos`, `MG996R servos`) win over generic `servo`, while an explicitly requested generic/auxiliary servo stays discoverable beside named servos.
- **Required component counts:** `app/api/ai/generate/component-requirements.ts` maps DOF/axis wording (`6dof`, `6-DOF`, `six-axis`, `6 degrees of freedom`) or explicit servo quantity to the required servo count, including generic vs SG90/MG996R variant selection, so `requiredComponentCounts` contains `{ type: "servo", count: 6 }` for "make a 6dof robot arm".
- **Circuit generation contract:** `app/api/ai/generate/implementation.ts` adds a create-mode `ROBOT ARM BUILD CONTRACT` with the exact joint/servo count, ordered labels (`base`, `shoulder`, `elbow`, `wrist_roll`, `wrist_pitch`, `tool_roll` for 6 DOF), distinct supported digital/PWM pins, one `Servo` object per joint, a visible safe pose cycle, no unrequested LED/resistor/sensor demo parts, and a warning for multi-servo external 5V supply sizing. Coverage validation also rejects extra servos beyond the requested count for robot-arm prompts.
- **Robot design guidance & fixture:** `lib/robotics/ai/design.ts` adds a concrete `REFERENCE 6-DOF INDUSTRIAL ARM LAYOUT` (7 links / 6 joints / static gripper on the tool link) and a `REFERENCE 7-12 DOF REDUNDANT ARM EXTENSION` (insert N-6 inline roll hub/spindle segments between elbow and wrist; exact one-to-one servo bindings). `buildRobotUserContent` now emits an `armBindingRule` for explicit DOF requests: when servo count equals requested arm DOF (e.g. 8 servos for 8 DOF), the gripper must be static with no actuator; only a spare servo beyond the arm joints may actuate the gripper. `lib/robotics/fixtures.ts` adds `ARM_6DOF` ("6-DOF Industrial Robot Arm", 7 links, 6 joints, static gripper, generic servo bindings) to `VALID_ROBOT_FIXTURES` and exports.
- **Tests:** `component-requirements.test.ts`, `discovery.test.ts`, `route.test.ts` (6-DOF prompt sends 6 required servos, no LED/resistor extras, binds `ARM_6DOF`; legacy no-servo robot warning case retained) and `validate.test.ts` (real headless probe + validation on `ARM_6DOF` with prompt "make a 6dof robot arm").
- **Live API verification:** `POST /api/ai/generate` with `{ "prompt": "make a 6dof robot arm", "generationModeOverride": "create" }` returned HTTP 200 in ~12 s: project "6-Axis Robot Arm" with Arduino Uno + 6 generic servos (18 wires, automatic ground returns, no LED/resistor), a 6-servo pose-cycle sketch, and `project.robotics` = "6-DOF Industrial Robot Arm" (7 links, 6 joints, static tool gripper, six generic servo bindings, no head/neck); warnings included the external 5V supply recommendation and two small geometry snap notices.
- **7-8+ DOF live verification:** `"make an 8dof robot arm"` now returns HTTP 200 with an 8-servo circuit and an "8-DOF Industrial Redundant Robot Arm" (9 links, 8 joints, static tool gripper, no duplicate servo binding, 0 repairs); `"make a 7dof robot arm"` returns 7 servos plus a "7-DOF Industrial Robot Arm" (8 links, 7 joints, static tool gripper; one geometry-snap repair). Earlier 8-DOF failures were caused by the model adding an actuated gripper reusing `servo_joint_8` because no explicit binding rule/static-gripper instruction existed above 6 DOF.
- **Verification:** full suite **929 tests** pass, `tsc --noEmit`, `eslint`, and production build pass.

### Pan-tilt floating head fix (2027-01-01)

A generated 2-DOF pan-tilt mount looked broken: the head plate/block hovered between the white bracket ears without a visible axle. Root cause: pan-tilt head links had only a flat plate + top accessory disc; the validator accepted the joint because the pivot origin lay inside the bracket's AABB even though no geometry bridged to the ears.

- **Deterministic repair (`lib/robotics/ai/validate.ts`):** `repairPanTiltPivotHardware` runs after clevis alignment. When a horizontal joint's parent has a `pan-tilt` bracket and the child has no bearing caps on both outer ear faces, it adds a steel axle `rod` along the tilt axis (length = bracket width * 1.04) plus two steel bearing cap `disc`s centered on the outer ear faces at +/- (bracket width / 2 + 0.002), with rotationDeg [0, 90, 0] for an X-axis tilt joint. Existing hardware is detected and left untouched.
- **Design guidance:** `design.ts` adds a concrete `REFERENCE 2-DOF PAN-TILT LAYOUT` requiring the axle rod and bearing caps, plus head/bracket dimensions.
- **Fixture:** `PAN_TILT_2DOF` head now carries the steel axle rod + two bearing caps (rendered like proper hub caps through both ears). Visual QA in `/lab/robot`: head visibly mounted on the axle between both ears, no floating block.
- **Test:** `validate.test.ts` strips the head hub hardware from a pan-tilt clone and verifies validation re-adds the axle + two bearing caps with the right alignment/warning; fixture validation/probe tests still pass. Live `"make a 2dof pan tilt robot"` returns a "2-DOF Pan-Tilt Mount" with the axle and bearing caps present.
- **Verification:** full suite **930 tests** pass, `tsc --noEmit`, `eslint`, and production build pass.

### Per-servo potentiometer edits & board auto-upgrade (2027-01-01)

Editing a robot project with **"add potentiometers for each servo bruh"** failed with `project.components[N].type is outside the selected simulation catalog` for eight existing servos. Root causes:

- **Variant loss during edits:** `selectGenerationComponents` saw the generic word "servo" in the prompt and exact-matched generic `servo`, replacing the project's existing `sg90-servo`/`mg996r-servo` variants in the selected catalog; validation then rejected every existing specific servo component.
- **No per-servo pot contract:** the prompt only required 1 potentiometer, so the model added 2 pots + an extra generic servo; and an 8-servo Uno circuit only has 6 analog inputs (A0-A5), so 8 pots cannot fit on an Uno.

Fixes:

- **`lib/circuit/discovery.ts`:** `keepVariants` now always keeps every variant already present in the current project alongside explicitly requested variants; generic `servo` is suppressed when the project already uses SG90/MG996R servos unless the prompt explicitly asks for a generic/auxiliary/extra servo.
- **`component-requirements.ts`:** added `requestsPotentiometerPerServo` (`potentiometers/pots for each/every/all servo`, `pot per servo`) and per-servo count inference.
- **`implementation.ts`:** per-servo-pot requests now require exactly one potentiometer per servo and keep the existing servo count unchanged; every pot SIG must wire to a distinct analog-capable board pin; a `set_program` update with `analogRead()` is required and validated. The create/edit prompt gets a `POTENTIOMETER-PER-SERVO CONTRACT`. When servo count exceeds the current board's analog inputs (e.g., 8 servos on an Uno), the edit/create flow automatically upgrades the controller to Arduino Mega 2560 (preserving wiring only when existing board pin IDs remain valid) and reports the upgrade in assumptions/warnings.
- **Live verification:** created a headless 8-servo SG90 quadruped, then edited with `"add potentiometers for each servo bruh"`: response succeeded with board `arduino-mega-2560` (upgrade notice shown), 8 SG90 servos unchanged, 8 potentiometers wired to A0-A7, VCC/GND connected, and sketch updated with 8 `analogRead` calls mapped to all 8 `Servo.write` joints.
- **Tests:** `component-requirements.test.ts`, `discovery.test.ts` (variant preservation during edits), and `route.test.ts` (Uno→Mega upgrade helper) added; full suite **933 tests** pass, `tsc --noEmit`, `eslint`, production build pass.

### Quadruped forward-walk fix (2027-01-01)

Asking AI to **"make the robot move forward"** on an 8-SG90 quadruped left the robot lying upside down in Studio, not moving and reporting servo stall/over-current warnings. Root causes:

- **Impossible torque-to-mass ratio:** the generated quadruped used a 0.26x0.14x0.04 m solid plastic body (about 2.4 kg total) on eight SG90 micro servos rated at 0.18 N·m. The servos cannot hold the body up even at home pose, so all eight stalled immediately. `probeRobotPhysics` only checked finite state and joint limits, not whether a mobile robot actually holds its home pose, so the under-torqued robot passed validation.
- **Untested firmware gait:** the model's sketch alternated two diagonal poses with 300 ms jumps and no physics validation; it lifted diagonal pairs with no stable support, over-torqued the SG90s, and fell. The previous fixture gait test only checked a slow knee-lift cycle with heavy-duty generic servos, never forward travel.
- **No gait regeneration on locomotion edits:** a valid existing robot was kept without re-checking its stand capability, and no deterministic walk program existed for the quadruped archetype.

Fixes:

- **Torque-safe quadruped sizing:** `design.ts` now gives an SG90 micro-quadruped recipe (0.14x0.08x0.02 m plastic body, 0.05x0.03x0.008 m sensor plate, 0.055 m legs, hip origins at +/-0.05/0.032/0.096, ~0.4 kg total) and sends a `quadrupedRule` in `buildRobotUserContent` based on the supplied servo models. `lib/robotics/fixtures.ts` adds the matching `QUADRUPED_MICRO_8DOF` fixture.
- **Powered-hold posture validation:** `probeRobotPhysics` now holds mobile robots at home for 500 ms with rated servo torque and rejects root drops >0.03 m or tilt changes >0.20 rad, with a torque/sizing repair instruction that tells the robot model exactly how to shrink the mechanism. `runRoboticsGenerationStage` validates an existing robot on pure locomotion edits, passes prior validation issues to the robot model, and skips robot regeneration entirely when the robot already stands and only the walk program is needed.
- **Deterministic, physics-tested walk gait (`lib/robotics/quadruped-gait.ts`):** detects forward-walk prompts, reads the actual quadruped joint tree, servo wiring pins, axis signs, link lengths, and offsets, then generates a 16-step diagonal trot sketch (320 ms cycle, 20 ms samples, stride 0.12 x link length, lift 0.08 x link length) that replaces the model's sketch after the robot stage for a compatible 8-DOF quadruped. The first gait tuning (0.327/0.273) passed on the aluminum fixture but flipped the AI-generated plastic/default-damping robot around 7 s in Studio browser timing; the current lower stride/lift was stress-tested with 50-80 ms UI drive updates, jitter, and 0.7-1.25x physics-rate drift.
- **Quadruped creation defaults (`lib/circuit/quadruped.ts`):** quadruped prompts now default to 8 servos, pick named SG90/MG996R variants, and keep unrelated sensors/LED demo parts out of discovery.
- **Tests:** `quadruped-gait.test.ts` verifies prompt detection, sketch compilation, pin mapping, forward walking in MuJoCo under both 20 ms synchronous updates and 50 ms + jitter + rate-lag browser timing, and the sketch installer. `route.test.ts` verifies a heavy SG90 quadruped edit repairs the robot using prior physics issues and installs the deterministic walk sketch, while a valid micro quadruped edit skips robot regeneration. `validate.test.ts` rejects the heavy SG90 quadruped and accepts `QUADRUPED_MICRO_8DOF`.
- **Live verification:** edited the stored 8-SG90 quadruped via `POST /api/ai/generate` with `"make the robot move forward"`: it replaced the 2.4 kg robot with "Micro Quadruped 8-DOF Robot", preserved all 8 SG90 servos/pins, and installed the 16-step walk sketch. In the browser Studio simulation the robot stayed upright and advanced forward 0.67 m in 13.6 s (no fall, no stall; transient over-current warnings clear to Problems 0).
- **Verification:** full suite **938 tests** pass, `tsc --noEmit`, `eslint`, production build pass.

### AI CAD foundation (Phase 0-2 start, 2027-01-01)

Started the CAD-to-robot-simulation plan with a working B-rep CAD layer derived from generated robots.

- **Engine decision:** spiked Replicad and brepjs on an SG90 mount plate and a robot link. Chose **brepjs + occt-wasm** for the first CAD bridge: Apache-2.0, smaller WASM payload (~4.5 MB compressed), strict TypeScript B-rep types, STEP/STL export, exact volume and center-of-mass measurements. Replicad worked but carries a larger ~23 MB WASM payload.
- **Tau runtime spike (corrected):** after initially deferring it from package metadata, installed `@taucad/runtime@0.1.0-beta.10`, `@taucad/replicad`, `@taucad/esbuild`, and `zod` and ran the real Node runtime on a deterministic SG90 mount-plate Replicad source. It succeeded in ~2.58 s and exported valid `assembly.step` (26,686 bytes), binary STL (25,084 bytes), and GLB (19,248 bytes). Tau works in Node. It is still not the default CAD engine because it is a beta source-evaluation runtime (bundler + Replicad/OCCT WASM), and browser Worker/Next.js embedding and GeoSpec checks were not verified in this spike. A clean temp install of `@taucad/runtime`, `@taucad/replicad`, `@taucad/esbuild`, and `zod` pulled 174 packages and about 194 MB of `node_modules` (including optional native tooling); the browser-relevant WASM files alone are ~22 MB for Replicad single-threaded plus ~13 MB for esbuild raw. The temporary packages were removed after the spike. Keep the CAD adapter boundary so Tau can be adopted for the browser worker/editor/GeoSpec layer later if wanted.
- **Catalog and templates (`lib/robotics/cad/catalog.ts`, `templates.ts`):** added verified SG90 mounting dimensions, M2/M3 clearance data, FDM/laser defaults, and parametric B-rep templates for an SG90 servo mount plate with real clearance holes and a robot link beam with end bores and lightening slot. The SG90 plate volume is checked analytically against plate volume minus two holes.
- **Robot CAD bridge (`lib/robotics/cad/robot-cad.ts`):** converts every part of the current `RoboticsProject` into exact B-rep solids at the home pose using the same primitives, materials, and link transforms that drive the robot simulation, then computes CAD-derived volume, mass, and center of mass. Exports a deterministic ZIP with a named STEP assembly (`robot.step`), per-part binary STLs, `manifest.json`, `bom.csv`, and README notes. Mesh parts are explicitly marked as conservative box proxies in the manifest.
- **API and UI:** added `POST /api/robot/cad` (validates the robot model, returns a ZIP with part count and total CAD mass headers) and a **Download CAD package (.zip)** action in the robot Inspector.
- **Verification:** `cad.test.ts` covers exact SG90 plate volume, link STEP/STL, micro-quadruped CAD package (14 parts, CAD mass matches model mass), articulated arm package, and the API route ZIP response. Live `POST /api/robot/cad` on the saved quadruped returned HTTP 200, `application/zip`, `PK` magic, `brepjs/occt-wasm`, 14 parts, ~378 KB package. Full suite **942 tests** pass, `tsc --noEmit`, `eslint`, production build pass.
- **Next:** browser worker execution of the CAD runtime, exact template-generated servo mounts/links in generated robots (replacing primitive-only proxies), CAD-derived mass/inertia feeding simulation directly, and physical calibration.
