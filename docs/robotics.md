# Cirkitra Robotics — Architecture & Verification Notes

## Current status

Phases 0–4 are complete: clean baseline, MuJoCo browser proof, robot data model + MJCF compiler, the 3D Robot tab, and live MuJoCo physics with manual servo controls in 3D. Circuit/firmware coupling is next (Phase 5).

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

## Phase log

- **Phase 0 — 2026-12-31:** baseline cleaned, security payload removed, type-check/lint/build/714 tests pass.
- **Phase 1 — 2026-12-31:** MuJoCo WASM + Web Worker + Three.js lab proof passes headless and browser verification; 719 tests pass.
- **Phase 2 — 2026-12-31:** robot schema, physical derivation, deterministic MJCF compiler, three reference fixtures, and project integration complete; 749 tests pass.
- **Phase 3 — 2026-12-31:** static 3D Robot tab, procedural mechanical visuals, joint hardware, Studio view switch, dev fixture gallery, and browser/home-pose verification complete; 750 tests pass. Ready for Gate 3 review.
- **Phase 4 — 2026-12-31:** live MuJoCo physics worker, pure servo controller, flat world-pose rendering, physics/joint controls, mass/torque editing with recompile+reset, lifecycle cleanup, production CSP WebAssembly support, and headless/browser/production-performance verification complete; 762 tests pass. Ready for Gate 4 review.
