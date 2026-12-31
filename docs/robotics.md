# Cirkitra Robotics — Architecture & Verification Notes

## Current status

Phase 0 (clean baseline) and Phase 1 (MuJoCo browser proof) are complete. No product robotics code exists yet; the product robot schema/compiler starts in Phase 2.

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

## Phase log

- **Phase 0 — 2026-12-31:** baseline cleaned, security payload removed, type-check/lint/build/714 tests pass.
- **Phase 1 — 2026-12-31:** MuJoCo WASM + Web Worker + Three.js lab proof passes headless and browser verification; 719 tests pass. Ready for Gate 1 review.
