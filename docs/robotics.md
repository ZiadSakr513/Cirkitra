# Cirkitra Robotics — Architecture & Verification Notes

## Current status

Phase 0 (clean baseline) is complete. No product robotics code exists yet; the 3D robot work starts with the MuJoCo browser proof in Phase 1.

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

## Phase log

- **Phase 0 — 2026-12-31:** baseline cleaned, security payload removed, type-check/lint/build/714 tests pass.
