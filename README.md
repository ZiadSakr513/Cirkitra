# Cirkitra

Cirkitra is a browser-based Arduino Uno workbench. Describe a circuit, review the generated schematic and C++ sketch, edit either one, then run the supported firmware subset in a deterministic digital simulator.

## Included in v1

- Gemini-backed structured circuit generation with strict server-side validation
- Editable schematic with a supported component library, draggable parts, and pin-to-pin wiring
- Arduino code editor with build diagnostics, run/pause/reset/step controls, speed selection, live outputs, and Serial monitor
- Kinematic 3D robot view (`3D Robot` tab) driven by the same simulator: AI-generated mechanical arms, pan-tilt mounts, and gripper mechanisms (purely mechanical visuals — no servos/electronics rendered in 3D) whose joints follow the circuit's servo commands (see `docs/robotics.md`; kinematic only — no physics)
- Local autosave plus portable `.aics` project import/export (including the optional `robotics` model)
- Gemini 3.5 Flash-Lite ("Autopilot") structured generation with simulation-guided repair loops
- Explicit Gemini error handling that preserves the open project when generation fails (a failed 3D robot stage never blocks the validated circuit)
- Responsive dark workbench interface

## Local setup

Requires Node.js 22.13 or newer.

```bash
npm install
copy .env.example .env.local
npm run dev
```

Add a newly-created Google AI Studio key to `.env.local`:

```text
GEMINI_API_KEY=your_replacement_key
```

Never commit `.env.local`; environment files are ignored by Git.

### Local preview without sign-in

For local development only, set `CIRKITRA_LOCAL_PREVIEW=true` in `.env.local` (and a
real `CIRKITRA_OWNER_UID` to read that account's projects). Requests from
`localhost` / `127.0.0.1` then reach `/projects` and `/studio` without a Firebase
session. The shortcut is ignored in production builds and for non-loopback hosts.

## Validation

```bash
npm test
npm run lint
```

Browser verification for the 3D robot feature is recorded in `docs/robotics-browser-verification.md`.

The browser runtime intentionally implements a safe Arduino subset (digital/analog I/O, `Servo`, `LiquidCrystal`, supported sensor/display libraries, timing, and serial output) instead of executing arbitrary native libraries. Unsupported C++ or peripherals are surfaced as diagnostics instead of being executed unsafely. The `/api/compile` route currently produces simulator IR; connecting an isolated Arduino CLI worker is the next step for true AVR binary compilation.
