# 3D Robotics (Kinematic)

Cirkitra can generate and display a **kinematic 3D robot model** alongside the 2D circuit. Robot joints follow the
servo angles produced by the existing circuit simulator — there is no physics engine (no torque, gravity, inertia,
friction, or collisions), consistent with the simulator's documented limits.

## Supported family (v1)

- Servo-driven arm-style mechanisms made of revolute joints: robot arms, pan-tilt heads, arm + gripper/wrist links.
- Every joint is bound to one servo component in the circuit (`servo`, `sg90-servo`, `mg996r-servo`).
- Robots are always attached to a circuit project (no standalone robot-only projects).
- Other robot families (rovers with DC motors, steppers, hexapods, IK) are intentionally out of scope for v1.

## Data model (`lib/robotics/schema.ts`)

`CircuitProject.robotics?: RoboticsProject` — optional, data-only, JSON-serializable, URDF-shaped:

- `schemaVersion: 1`, `name`
- `links[]` (1..12): `{ id, name, parts[] }` (or legacy `geometry[]`, at least one of the two required):
  - `parts[]` (1..12 per link, ≤ 60 total): **purely mechanical** hardware parts in the link-local frame (+Z up):
    - `{ kind: "plate", size: [x,y,z], cornerRadius?, holes?: "none"|"corners"|"grid"|"slot", material? }` — extruded
      cut plate with real through-holes / slots and beveled edges.
    - `{ kind: "disc", radius, thickness?, teeth?, holes?: "none"|"boltCircle"|"center", material? }` — round
      platter/flange with center bore, optional gear-tooth rim and bolt-circle fasteners (turntable, wrist flange).
    - `{ kind: "link", style?: "beam"|"channel"|"flat" (legacy, ignored), length, width?, thickness?, lighteningHoles?, material? }`
      — clevis arm segment: extruded web with real lightening cutouts ending in a rounded boss at z=length, plus twin
      fork cheeks at the pivot end (z=0) and a fork cross-bolt.
    - `{ kind: "strut", length, width?, thickness?, holes?, material? }` — single vertical shoulder tower web with a
      rounded top boss and real cutouts.
    - `{ kind: "bracket", style: "u"|"l"|"pan-tilt", width?, height?, depth?, thickness?, material? }` — cut-sheet
      bracket with real holes, ear pivot holes and base bolts; `pan-tilt` ears straddle at ±0.0135 m (fork spacing).
    - `{ kind: "gripper", fingerLength?, width?, opening?, material? }` — wrist clevis fork + flange + molded body +
      side plates + two extruded pivoting jaws + pivot bosses + central drive pedestal with front linkage bars +
      rubber grip pads. The tool head is mounted rotated 90° about the tool axis (+Z) relative to the wrist fork:
      the body is wide along Y and the jaws separate along local Y (the shoulder/elbow/wrist pitch axis), so the
      gripper opens horizontally (side to side) in every arm pose instead of tilting vertical with the forearm.
    - `{ kind: "screw", length?, radius?, material? }`, `{ kind: "standoff", length?, radius?, material? }` — socket
      screws, hex brass spacers and round rubber feet (`material: "rubber"`).
    - Every part supports optional `origin: [x,y,z]` and `rotationDeg: [x,y,z]` and a mechanical `material`:
      `aluminum, aluminum-dark, aluminum-black, acrylic, plastic-dark, plastic-light, brass, steel, rubber`.
    - Legacy v1 parts (`camera`, `servoHardware`, materials `servo-blue`, `servo-black`, `pcb-green`, `lens-glass`,
      `led-*`) are still **accepted by the parser** so old saved projects load; `camera` renders as a neutral
      mechanical head plate with mounting holes (no lens/PCB), and legacy material ids map to neutral structural
      materials. New AI generations are rejected if they emit legacy kinds/materials.
  - legacy `geometry[]`: `{ kind: "box"|"cylinder"|"sphere", ... }` still validates and renders through a fallback path so old saved projects stay compatible. New AI outputs must use `parts`.
- `joints[]` (0..10): `{ id, name, type: "revolute", parentLinkId, childLinkId, origin, axis, limits: { minDeg, maxDeg }, homeDeg, actuator?, servoHardware? }`
  - `actuator?: { componentId, direction: 1|-1, offsetDeg }` binds the joint to a circuit servo:
    `jointDeg = clamp(offsetDeg + direction * servoAngleDeg, minDeg, maxDeg)`.
  - `servoHardware?` is accepted from old saved projects but ignored (no servo visuals exist in 3D anymore).
- Conventions: meters/degrees, right-handed, +Z up. Single root link; every non-root link is the child of exactly
  one joint; ids are lowercase slugs (`^[a-z][a-z0-9_]*$`).
- Structural validation/bounds live in `safeParseRoboticsProject` and are enforced when projects are parsed,
  imported, exported, and generated. Old projects without `robotics` remain valid.
- **Purely mechanical 3D (no electronics):** the 3D view shows only the mechanism. Servos, horns, PCBs, lenses, LEDs
  and wires are never modeled; the 2D circuit still holds the real servo components that drive the joints.
- **Automatic mechanical joint hardware:** at every joint the renderer adds a bearing assembly aligned to
  `joint.axis` and attached to the parent link:
  - non-vertical joints → **clevis joint module** (`buildClevisJointModule`): dark anodized bearing drum seated in the
    child link's fork gap, steel bearing rings, dark bearing caps on both outer cheek faces (`JOINT_CAP_OFFSET`), each
    with a center hex axle bolt, washer and four cap bolts. Link fork cheeks wrap the parent link's rounded end boss,
    so every pitch joint visibly reads fork → drum → caps → bolts.
  - vertical yaw joints → **slewing ring** (`buildSlewingRing`) only when neither adjacent link already supplies disc
    hardware; the reference archetypes author a static bearing ring on the base + toothed rotating platter on the
    turret, which take the ring's place.
  Fork geometry constants shared between builder and joint module live in `lib/robotics/parts.ts`
  (`FORK_GAP = 0.022`, `CHEEK_THICKNESS = 0.005`, `CHEEK_OFFSET = 0.0135`, `WEB_THICKNESS = 0.018`,
  `JOINT_CAP_OFFSET`, `JOINT_AXLE_OFFSET`).

## Runtime architecture

```
Circuit simulator (existing MultiBoardSimulator / solveCircuit)
  │ snapshot.servos[], componentStates, status, speed
  ▼
lib/robotics/bridge.ts     resolveJointCommands(project, robotics, snapshot)  → JointCommand[]
  │                        stepJointAngles(prev, commands, model, timing/status) → smoothed angles
  ▼
app/use-robot-pose.ts      rAF loop → anglesRef (reset to home on idle; hold on pause/error/no command)
  ▼
app/robot-viewport.tsx     lazy-loaded three.js canvas; applies poses from lib/robotics/kinematics.ts
  ├ lib/robotics/parts.ts          pure builders: hardware parts → primitive descriptors (headless-testable)
  ├ app/robot-parts-three.ts       descriptors → three.js meshes, shared material library, geometry/material cache
  └ solveRobotPose(model, angles)  → per-link position + quaternion (pure, headless-testable)
```

**Studio rendering:** `RoomEnvironment` PMREM environment reflections, ACES Filmic tone mapping (exposure 1.03),
`PCFShadowMap` shadows from a fitted key light, dark circular studio deck with contact shadows, beveled geometry
(`RoundedBoxGeometry`, `ExtrudeGeometry` with real through-holes/slots and beveled edges for plates, discs, links,
struts, brackets and gripper jaws), and a mechanical PBR palette: brushed `aluminum` (#96a1ae), dark anodized
`aluminum-dark` (#3a4350), `aluminum-black` bearing drums (#1d232b), steel fasteners, brass standoffs, molded dark
plastic, rubber feet/pads and optional smoky acrylic. Legacy electronics material ids map to neutral structural specs
(no blue servos, green PCBs, lenses or LEDs are rendered). All geometry is procedural (no GLB/texture assets);
three.js loads only inside the lazy viewport chunk. `app/robot-parts-three.ts` builds `extrudedPlate` geometry in
three planes (`xy`, `xz`, `yz`) via an explicit basis matrix and caches geometry/materials by descriptor key.

- `resolveJointCommands` mirrors the 2D schematic servo lookup (wired `SIG` pin → attached, powered servo) and reports
  reasons: `unbound`, `component-missing`, `not-servo`, `servo-not-wired`, `servo-not-attached`, `unpowered`.
- Animation semantics match the 2D servo horn: idle → home, running → ease toward target at 240°/s × playback speed
  (0.05 s frame cap), paused/completed/error/missing command → hold. Playback controls are shared with the 2D view.
- Rendering uses `three` directly (no `urdf-loader`): the spike showed urdf-loader requires browser `DOMParser`
  (breaks headless Node tests), so the scene is built from `RoboticsProject` primitives with `solveRobotPose` as the
  single forward-kinematics source.

## AI generation stage (`lib/robotics/generation.ts`)

Runs inside `/api/ai/generate` **after** the circuit passes validation and only when eligible:

- Build mode, final circuit contains a servo component, and the prompt has robotics/mechanism intent (or an edit
  broke a bound servo reference).
- Gemini (`gemini-3.5-flash-lite`, structured JSON output matching the `RoboticsProject` schema) receives the prompt,
  circuit servo list/wiring summary, sketch excerpt, three reference archetypes, and (for edits) the previous robot.
- The stage requires every link to use the mechanical **parts** catalog (legacy primitive geometry is rejected for new
  AI output and triggers a repair), rejects legacy `camera` parts and legacy electronics material ids in generated
  candidates, and enforces that the joint count never exceeds the number of distinct servos in the circuit (a
  requested gripper with too few servos is modeled as a fixed visual gripper on the last link, not an extra joint).
- **Assembly validation** (`generatedRobotAssemblyIssues`) rejects sparse/floating models: the root link must rest on
  z=0, every joint origin must be within ~12 mm of geometry in both its parent and child links (AABBs computed from
  the part descriptors including rotation/origin), and the repair loop feeds specific messages back to the model
  (e.g. add standoffs/deck/bearing ring/shoulder strut with origins). The prompt embeds the complete base/turret/
  pan-tilt part recipes with explicit origins; `MAX_ROBOTICS_OUTPUT_TOKENS` is 6,000 and the repair loop allows up to
  3 repairs (`MAX_ROBOTICS_REPAIRS`).
- Live calibration (2026-12-29): P1 pan-tilt, P2 3-DOF arm (via the live stage after a provider 503), P3 3-servo
  arm+gripper (fixed gripper, no extra joint) and P3 4-servo arm+gripper all produced connected mechanical models;
  details and screenshots are recorded in `docs/robotics-browser-verification.md`.
- The prompt/catalog (`roboticsSystemInstruction`) is mechanical-only: plate, disc, link, strut, bracket, gripper,
  screw, standoff; joint bearings/caps/bolts are automatic; layered-base, turret (toothed platter + shoulder strut) and
  pan-tilt yoke recipes are described. The provider schema exposes `teeth` and no longer exposes camera fields or
  `servoHardware`.
- **Default gripper end effector:** every arm-like robot (a model with a pitch joint) must include a `gripper` on its
  tool end even when the prompt does not mention one — as a wrist-joint child link when a spare servo exists, or as a
  fixed gripper part on the last arm link at its end (`origin [0,0,linkLength]`) when there is no spare servo.
  `generatedRobotEndEffectorIssues(robotics, prompt)` (`gripperExpectationForPrompt`) enforces this in the repair loop:
  prompts explicitly asking for no gripper/claw/end-effector are exempt (and cannot include one); pan-tilt/gimbal/
  camera/sensor mounts and alternate tool requests (pen holder, suction, magnet, etc.) are exempt unless they
  explicitly mention a gripper. The `ARM_3DOF` reference archetype now carries a fixed gripper on its forearm end, so
  the 3-servo reference matches the rule.
- Reference archetypes (`lib/robotics/fixtures.ts`) are mechanical parts-based: pan-tilt mount (layered base,
  toothed platter, pan-tilt yoke bracket, rounded mechanical head plate + front mounting plate), 3-DOF arm (layered
  0.20×0.16 m base with rubber feet/brass standoffs/static bearing ring, toothed turret platter, shoulder strut tower,
  0.15 m clevis upper arm, 0.115 m clevis forearm with a **fixed gripper** at its end), and 4-DOF arm adding a wrist
  clevis and pivoting-jaw gripper.
- `validateRoboticsBinding` checks every joint binds a distinct existing servo, the servo `SIG` pin is wired, and a
  short deterministic simulation probe confirms the sketch attaches (and powers) the bound servos. Missing optional
  part dimensions fall back to sensible defaults (e.g. link width/thickness, bracket width/height/depth/thickness,
  camera/gripper dimensions) so a single omitted secondary number does not fail generation.
- Bounded repair loop (max 2 repairs) feeds validation issues back to the model; transient provider failures
  (408/429/5xx/network) retry twice (2 s / 5 s backoff) within the request deadline.
- Failure never fails the circuit: the response still succeeds with a warning ("The circuit is ready, but the 3D robot
  model could not be generated.") and no robotics field. Robotics tokens count toward the same usage accounting.
- Edits: unrelated edits with intact bindings keep the existing `robotics` untouched (no robot provider call);
  robotics-intent edits or edits that remove/retype a bound servo regenerate the robot with `previousRobotics` context.
- Deterministic rationale: if robot intent is requested but the circuit has no servo, the stage is skipped with
  "A 3D robot needs at least one servo component in the circuit; no 3D robot model was generated."

Implementation note: provider `responseJsonSchema` uses no nested `minItems`/`maxItems` constraints — Gemini rejects
such schemas with HTTP 400 "too many states for serving"; all bounds are enforced by the deterministic validator.

## Studio UI

- Center toolbar view switch: `Schematic | 3D Robot` (3D tab only when `project.robotics` parses).
- `3D Robot` tab (`app/robot-viewport.tsx`, dynamic import `ssr:false`): studio PBR lighting/deck, orbit/zoom/pan
  (`OrbitControls`), Reset view, robot caption ("Kinematic preview — joints follow servo commands"), interaction
  hint, and a joint overlay showing live angle + binding status (`Bound`, `Unbound`, `Servo missing`, `Servo not
  wired`, `Servo not attached`, `Unpowered`, `Not a servo`). The 3D view is mechanical-only: brushed aluminum clevis
  links with real cutouts, toothed turntables, dark anodized joint caps/drums with steel hex bolts, brass standoffs,
  rubber feet/pads, dark molded gripper body with machined jaws and front linkage bars. No servo boxes, horns, PCBs,
  camera lenses, LEDs or wiring appear in 3D. The `RobotViewport` no longer takes a `servoModels` prop.
- **Live potentiometer controls:** the 3D Robot viewport shows an **Inputs** overlay with a horizontal slider for every
  `potentiometer` in the circuit (drag, wheel ±1% / Shift ±5%, arrow/Page/Home/End keys, double-click resets to 50%,
  Escape cancels a drag). Dragging auto-starts the simulation if it was idle, and the slider updates
  `properties.value` through a live override path (`livePotOverridesRef` + `liveCircuitProjectRef` +
  `MultiBoardSimulator.updateLiveProject`) so the arm/servos follow in real time without React state updates,
  re-renders, saves, wire-routing requests or 3D scene rebuilds per input event. Studio commits once on release (one
  Undo step) and, while dragging in the 3D view, holds back snapshot UI renders (status changes still flush) while
  `useRobotPose` resolves commands from the live simulator snapshot at 60 fps.
  The schematic potentiometer dial is also directly draggable (`PotentiometerKnob`, vertical drag with Shift fine
  mode, wheel/keys, live `%` badge; the dial angle is updated directly on the DOM during drag and re-rendered on
  commit). One drag/wheel burst adds a single Undo step; the Inputs panel is collapsible and its state is persisted.
- Dev-only verification hooks: `data-robot-links`, `data-viewport-status`, `[data-joint-id]` rows with
  `data-joint-angle`/`data-joint-status`, and `window.__cirkitraRobot` (`getModel`, `getProject`, `getJointAngles`,
  `getPose`, `getCommands`, `getViewportState`) when `NODE_ENV !== "production"`.
- Persistence: whole-project JSON including `robotics` flows through client cache, Supabase `projects` payload,
  `.aics` export/import, rename/duplicate, and edit history.

## Reference archetypes & design references

`lib/robotics/fixtures.ts` defines validated reference models used for tests, dev previews, and prompt references:
`PAN_TILT_2DOF`, `ARM_3DOF`, `ARM_4DOF_GRIPPER` (actuator ids `servo1`… are placeholders replaced by the AI with real
circuit component ids). Joint ids/axes/limits/actuators are unchanged from v1; only link origins and parts were
re-authored for the mechanical redesign.

| Reference | Structural takeaway used |
|---|---|
| MeArm / laser-cut acrylic 4-DOF kits (MeArm, Keyestudio/Probots) | Layered base: bottom plate + rubber feet + brass standoffs + top deck + round rotating toothed platter; vertical tower; flat rounded links; two-jaw gripper plate with pivot bolts/link |
| EEZYbotARM Mk2 (Instructables / Thingiverse) | Base slewing ring with bolt circle, thick arm with parallel plates, M4/M5 axles, ~200 mm-class base with ~250 mm-class reach (base:reach ≈ 0.8–1.5×) |
| OmArm / clamshell robot-arm joint (GitHub `ElectronicsDoesRudy/Robotic-Arm`) | Pitch joint = inner part holding the rounded boss + outer fork straddling it, horn/flange hub, bearing cap on the opposite cheek, bolts through both cheeks |
| Worm-drive 3DOF arm paper (ASTESJ 2023) / KTH 5-axis arm | Forked links straddling a shaft with bearing support on both sides; stacked plates + spacers + visible bolts |
| Lynxmotion / V-style & geared two-jaw grippers | Wrist flange, two shaped jaws on pivot pins, linkage/gear bar, rubber pads |

Redesign rules encoded in the kit: every pitch joint visually reads fork cheeks → dark bearing drum → caps → hex
bolts; links are twin-plate clevis structures with real extruded cutouts; the base is a layered stack with a visible
turntable; the gripper is a real linkage-driven jaw assembly; proportions are 0.20×0.16 m base with 0.15 m upper arm
and 0.115 m forearm. To add or tune archetypes, update `fixtures.ts`, keep them passing `lib/robotics/schema.test.ts`,
`parts.test.ts`, `kinematics.test.ts` and `validateRoboticsBinding` in `lib/robotics/generation.test.ts`, and mirror
the prompt guidance in `lib/robotics/generation.ts` (`roboticsSystemInstruction`).

## Verification

- Unit tests: `lib/robotics/{schema,project-integration,kinematics,bridge,generation,parts}.test.ts`, plus robotics
  integration cases at the end of `app/api/ai/generate/route.test.ts`. Run via `npm test` (or targeted
  `node --experimental-transform-types --test <files>`).
- Browser verification logs (required for UI phases): `docs/robotics-browser-verification.md` with screenshots under
  `work/robotics-verification/phase-{2,3,4,5}/`, the first visual overhaul under
  `work/robotics-verification/visual-overhaul/`, and the mechanical redesign (v2) under
  `work/robotics-verification/mechanical-redesign/`. The `.aics` fixtures in `work/robotics-verification/fixtures/`
  were regenerated with the redesigned mechanical archetypes.
