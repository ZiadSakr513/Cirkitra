"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  ARM_3DOF,
  ARM_4DOF_GRIPPER,
  CARTESIAN_3DOF,
  DELTA_3DOF,
  GRIPPER_GRASP_TEST,
  HEXAPOD_12DOF,
  IMPORTED_MESH_BRACKET,
  MOBILE_MANIPULATOR,
  PAN_TILT_2DOF,
  PARALLELOGRAM_ARM_4DOF,
  QUADRUPED_8DOF,
  ROBOT_HAND_3FINGER,
  ROVER_2WD,
  ROVER_4WD,
  SCARA_4DOF,
  STEWART_6DOF,
  stewartLegTargets,
  TWIN_ARM_TURRET,
} from "../../../lib/robotics/fixtures.ts";
import type { RoboticsProject } from "../../../lib/robotics/schema.ts";
import type { RobotViewportStatus } from "../../robot-viewport";

const RobotViewport = dynamic(() => import("../../robot-viewport"), {
  ssr: false,
  loading: () => <div className="robot-fallback" role="status">Loading 3D view…</div>,
});

const FIXTURES: ReadonlyArray<{ id: string; label: string; model: RoboticsProject }> = [
  { id: "pan-tilt", label: "Pan-tilt 2-DOF", model: PAN_TILT_2DOF },
  { id: "arm-3dof", label: "3-DOF Arm", model: ARM_3DOF },
  { id: "arm-4dof", label: "4-DOF Arm + Gripper", model: ARM_4DOF_GRIPPER },
  { id: "cartesian-3dof", label: "Cartesian Gantry", model: CARTESIAN_3DOF },
  { id: "scara-4dof", label: "SCARA 4-DOF", model: SCARA_4DOF },
  { id: "twin-arm", label: "Twin-Arm Turret", model: TWIN_ARM_TURRET },
  { id: "rover-2wd", label: "2WD Rover", model: ROVER_2WD },
  { id: "rover-4wd", label: "4WD Rover", model: ROVER_4WD },
  { id: "grasp-test", label: "Grasp Test", model: GRIPPER_GRASP_TEST },
  { id: "mobile-manipulator", label: "Mobile Manipulator", model: MOBILE_MANIPULATOR },
  { id: "parallelogram-arm", label: "Parallelogram Arm", model: PARALLELOGRAM_ARM_4DOF },
  { id: "quadruped", label: "Quadruped 8-DOF", model: QUADRUPED_8DOF },
  { id: "three-finger-hand", label: "3-Finger Hand", model: ROBOT_HAND_3FINGER },
  { id: "delta-3dof", label: "Delta 3-DOF", model: DELTA_3DOF },
  { id: "hexapod-12dof", label: "Hexapod 12-DOF", model: HEXAPOD_12DOF },
  { id: "stewart-6dof", label: "Stewart 6-DOF", model: STEWART_6DOF },
  { id: "imported-mesh", label: "Imported Mesh", model: IMPORTED_MESH_BRACKET },
];

interface PreviewDrive {
  targetDeg: number;
  targetVelocityDegPerSec?: number;
  enabled: boolean;
  torqueScale?: number;
  speedScale?: number;
}

interface PreviewGripperDrive {
  openFraction: number;
  enabled?: boolean;
}

const GRASP_GRIPPER_KEY = "gripper_lift_carriage_2";

export default function RobotFixturePreview() {
  const [fixtureId, setFixtureId] = useState(FIXTURES[1].id);
  const [status, setStatus] = useState<RobotViewportStatus>("loading");
  const [editedModels, setEditedModels] = useState<Record<string, RoboticsProject>>({});
  const [running, setRunning] = useState(true);
  const [resetToken, setResetToken] = useState(0);
  const [graspPlaying, setGraspPlaying] = useState(false);
  const [graspDrives, setGraspDrives] = useState<Record<string, PreviewDrive> | undefined>();
  const [graspGrippers, setGraspGrippers] = useState<Record<string, PreviewGripperDrive> | undefined>();
  const [driveMode, setDriveMode] = useState<"stop" | "forward" | "reverse" | "spin">("stop");
  const timersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const active = FIXTURES.find((fixture) => fixture.id === fixtureId) ?? FIXTURES[0];
  const activeModel = editedModels[active.id] ?? active.model;

  const clearGraspDemo = useCallback(() => {
    for (const timer of timersRef.current) clearTimeout(timer);
    timersRef.current = [];
    setGraspPlaying(false);
  }, []);

  useEffect(() => clearGraspDemo, [clearGraspDemo]);

  const selectFixture = (nextId: string) => {
    clearGraspDemo();
    setGraspDrives(undefined);
    setGraspGrippers(undefined);
    setDriveMode("stop");
    setRunning(true);
    setResetToken((token) => token + 1);
    setFixtureId(nextId);
  };

  const playGraspDemo = () => {
    clearGraspDemo();
    setGraspPlaying(true);
    setRunning(true);
    setResetToken((token) => token + 1);
    const at = (ms: number, action: () => void) => {
      timersRef.current.push(setTimeout(action, ms));
    };
    setGraspGrippers({ [GRASP_GRIPPER_KEY]: { openFraction: 1, enabled: true } });
    setGraspDrives({ lift: { targetDeg: 0, enabled: true } });
    // 1) Close jaws on the block, 2) lift and hold, 3) open to release, 4) lower.
    at(900, () => setGraspGrippers({ [GRASP_GRIPPER_KEY]: { openFraction: 0, enabled: true } }));
    at(1800, () => setGraspDrives({ lift: { targetDeg: 0.06, enabled: true } }));
    at(4400, () => setGraspGrippers({ [GRASP_GRIPPER_KEY]: { openFraction: 1, enabled: true } }));
    at(5800, () => setGraspDrives({ lift: { targetDeg: 0, enabled: true } }));
    at(6800, () => setGraspPlaying(false));
  };

  const playParallelogramDemo = () => {
    clearGraspDemo();
    setGraspPlaying(true);
    setRunning(true);
    setResetToken((token) => token + 1);
    const at = (ms: number, action: () => void) => {
      timersRef.current.push(setTimeout(action, ms));
    };
    setGraspGrippers({ gripper_tool_0: { openFraction: 0, enabled: true } });
    setGraspDrives({
      shoulder: { targetDeg: 40, enabled: true },
      waist: { targetDeg: 25, enabled: true },
      wrist_roll: { targetDeg: 30, enabled: true },
    });
    at(1400, () => setGraspDrives({
      shoulder: { targetDeg: -40, enabled: true },
      waist: { targetDeg: -25, enabled: true },
      wrist_roll: { targetDeg: -30, enabled: true },
    }));
    at(2800, () => setGraspDrives({
      shoulder: { targetDeg: 0, enabled: true },
      waist: { targetDeg: 0, enabled: true },
      wrist_roll: { targetDeg: 0, enabled: true },
    }));
    at(3300, () => setGraspGrippers({ gripper_tool_0: { openFraction: 1, enabled: true } }));
    at(3800, () => setGraspPlaying(false));
  };

  const playHandDemo = () => {
    clearGraspDemo();
    setGraspPlaying(true);
    setRunning(true);
    setResetToken((token) => token + 1);
    const at = (ms: number, action: () => void) => {
      timersRef.current.push(setTimeout(action, ms));
    };
    const fingerDrives = (close: boolean): Record<string, PreviewDrive> => {
      const next: Record<string, PreviewDrive> = { lift: { targetDeg: 0, enabled: true } };
      for (const tag of ["finger_a", "finger_b", "finger_c"]) {
        next[`${tag}_base`] = { targetDeg: close ? 15 : 0, enabled: true };
        next[`${tag}_tip`] = { targetDeg: close ? 25 : 0, enabled: true };
      }
      return next;
    };
    setGraspDrives(fingerDrives(false));
    at(900, () => setGraspDrives(fingerDrives(true)));
    at(1900, () => setGraspDrives({ ...fingerDrives(true), lift: { targetDeg: 0.075, enabled: true } }));
    at(4400, () => setGraspDrives({ ...fingerDrives(false), lift: { targetDeg: 0.075, enabled: true } }));
    at(5600, () => setGraspDrives(fingerDrives(false)));
    at(6800, () => setGraspPlaying(false));
  };

  const playQuadrupedDemo = () => {
    clearGraspDemo();
    setGraspPlaying(true);
    setRunning(true);
    setResetToken((token) => token + 1);
    const at = (ms: number, action: () => void) => {
      timersRef.current.push(setTimeout(action, ms));
    };
    const tags = ["front_left", "rear_right", "front_right", "rear_left"] as const;
    const allTags = ["front_left", "front_right", "rear_left", "rear_right"] as const;
    const drivesFor = (lifted: string | null): Record<string, PreviewDrive> => {
      const drives: Record<string, PreviewDrive> = {};
      for (const tag of allTags) {
        const liftedLeg = tag === lifted;
        drives[`hip_${tag}`] = { targetDeg: liftedLeg ? 28 : 35, enabled: true };
        drives[`knee_${tag}`] = { targetDeg: liftedLeg ? -88 : -70, enabled: true };
      }
      return drives;
    };
    setGraspDrives(drivesFor(null));
    let t = 250;
    for (let cycle = 0; cycle < 2; cycle += 1) {
      for (const tag of tags) {
        at(t, () => setGraspDrives(drivesFor(tag)));
        t += 420;
        at(t, () => setGraspDrives(drivesFor(null)));
        t += 260;
      }
    }
    at(t, () => setGraspPlaying(false));
  };

  const playDeltaDemo = () => {
    clearGraspDemo();
    setGraspPlaying(true);
    setRunning(true);
    setResetToken((token) => token + 1);
    const at = (ms: number, action: () => void) => {
      timersRef.current.push(setTimeout(action, ms));
    };
    const drivesFor = (a: number, b: number, c: number): Record<string, PreviewDrive> => ({
      carriage_a: { targetDeg: a, enabled: true },
      carriage_b: { targetDeg: b, enabled: true },
      carriage_c: { targetDeg: c, enabled: true },
    });
    setGraspDrives(drivesFor(0, 0, 0));
    at(1000, () => setGraspDrives(drivesFor(0.04, 0.04, 0.04)));
    at(2300, () => setGraspDrives(drivesFor(0.05, 0.015, 0.015)));
    at(3700, () => setGraspDrives(drivesFor(0.01, 0.045, 0.025)));
    at(5000, () => setGraspDrives(drivesFor(0, 0, 0)));
    at(6200, () => setGraspPlaying(false));
  };

  const playStewartDemo = () => {
    clearGraspDemo();
    setGraspPlaying(true);
    setRunning(true);
    setResetToken((token) => token + 1);
    const at = (ms: number, action: () => void) => {
      timersRef.current.push(setTimeout(action, ms));
    };
    const drivesFor = (targets: Record<string, number>): Record<string, PreviewDrive> =>
      Object.fromEntries(Object.entries(targets).map(([jointId, value]) => [jointId, { targetDeg: value, enabled: true }]));
    setGraspDrives(drivesFor(stewartLegTargets()));
    at(900, () => setGraspDrives(drivesFor(stewartLegTargets([0, 0, 0.02], [0, 0, 0]))));
    at(2700, () => setGraspDrives(drivesFor(stewartLegTargets([0, 0, 0.005], [6, -4, 0]))));
    at(4600, () => setGraspDrives(drivesFor(stewartLegTargets([0, 0, 0.015], [0, 0, 10]))));
    at(6500, () => setGraspDrives(drivesFor(stewartLegTargets())));
    at(7900, () => setGraspPlaying(false));
  };

  const playHexapodDemo = () => {
    clearGraspDemo();
    setGraspPlaying(true);
    setRunning(true);
    setResetToken((token) => token + 1);
    const at = (ms: number, action: () => void) => {
      timersRef.current.push(setTimeout(action, ms));
    };
    const tripodA = ["front_left", "mid_right", "rear_left"] as const;
    const tripodB = ["front_right", "mid_left", "rear_right"] as const;
    // Front/back hip and matching knee angles keep the planted tripod feet at
    // floor height through each sweep; the lifted tripod swings forward.
    const frontHip = 22;
    const backHip = 42;
    const frontKnee = -67;
    const backKnee = -68;
    const liftKnee = -95;
    const pose = (a: [number, number], b: [number, number]): Record<string, PreviewDrive> => {
      const drives: Record<string, PreviewDrive> = {};
      for (const tag of tripodA) {
        drives[`hip_${tag}`] = { targetDeg: a[0], enabled: true };
        drives[`knee_${tag}`] = { targetDeg: a[1], enabled: true };
      }
      for (const tag of tripodB) {
        drives[`hip_${tag}`] = { targetDeg: b[0], enabled: true };
        drives[`knee_${tag}`] = { targetDeg: b[1], enabled: true };
      }
      return drives;
    };
    const homePose: [number, number] = [35, -70];
    setGraspDrives(pose(homePose, homePose));
    let t = 150;
    const schedule = (durationMs: number, a: [number, number], b: [number, number]) => {
      at(t, () => setGraspDrives(pose(a, b)));
      t += durationMs;
    };
    // Two alternating-tripod stride cycles walk the chassis forward (+X).
    schedule(800, [frontHip, liftKnee], [backHip, backKnee]);
    schedule(200, [frontHip, frontKnee], [backHip, backKnee]);
    schedule(250, [frontHip, frontKnee], [backHip, liftKnee]);
    schedule(800, [backHip, backKnee], [frontHip, liftKnee]);
    schedule(200, [backHip, backKnee], [frontHip, frontKnee]);
    schedule(250, [backHip, liftKnee], [frontHip, frontKnee]);
    schedule(800, [frontHip, liftKnee], [backHip, backKnee]);
    schedule(200, [frontHip, frontKnee], [backHip, backKnee]);
    schedule(250, [frontHip, frontKnee], [backHip, liftKnee]);
    schedule(800, [backHip, backKnee], [frontHip, liftKnee]);
    schedule(200, [backHip, backKnee], [frontHip, frontKnee]);
    schedule(320, homePose, homePose);
    at(t, () => setGraspPlaying(false));
  };

  const lifecycle = useMemo(
    () => ({
      running,
      playbackSpeed: 1,
      resetToken,
      onToggleRunning: () => setRunning((value) => !value),
      onResetPose: () => {
        clearGraspDemo();
        setGraspDrives(undefined);
        setGraspGrippers(undefined);
        setResetToken((token) => token + 1);
      },
    }),
    [running, resetToken, clearGraspDemo],
  );

  const isGraspFixture = active.id === "grasp-test";
  const isParallelogramFixture = active.id === "parallelogram-arm";
  const isQuadrupedFixture = active.id === "quadruped";
  const isHandFixture = active.id === "three-finger-hand";
  const isDeltaFixture = active.id === "delta-3dof";
  const isHexapodFixture = active.id === "hexapod-12dof";
  const isStewartFixture = active.id === "stewart-6dof";
  const usesDemoDrives = isGraspFixture || isParallelogramFixture || isQuadrupedFixture || isHandFixture || isDeltaFixture || isHexapodFixture || isStewartFixture;
  const isRover = activeModel.joints.some((joint) => (joint.actuator?.drive ?? "servo") === "dcMotor");
  const roverDrives = useMemo(() => {
    if (!isRover || driveMode === "stop") return undefined;
    const next: Record<string, PreviewDrive> = {};
    for (const joint of activeModel.joints) {
      if ((joint.actuator?.drive ?? "servo") !== "dcMotor") continue;
      const isLeft = /left/i.test(joint.id);
      const direction = driveMode === "forward" ? 1 : driveMode === "reverse" ? -1 : isLeft ? -1 : 1;
      next[joint.id] = { targetDeg: 0, targetVelocityDegPerSec: direction * 220, enabled: true };
    }
    return next;
  }, [activeModel, driveMode, isRover]);
  const viewportDrives = driveMode !== "stop" ? roverDrives : usesDemoDrives ? graspDrives : undefined;

  return (
    <main
      style={{
        height: "100vh",
        display: "flex",
        flexDirection: "column",
        background: "#070c12",
        color: "#dbe5ee",
        fontFamily: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
      }}
    >
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "16px",
          padding: "12px 18px",
          borderBottom: "1px solid #1a2735",
          background: "#0a1118",
          flexWrap: "wrap",
        }}
      >
        <div>
          <span style={{ fontSize: "10px", fontWeight: 700, letterSpacing: "0.12em", textTransform: "uppercase", color: "#5eead4" }}>
            Phase 4 lab · dev only
          </span>
          <h1 style={{ margin: "2px 0 0", fontSize: "17px", fontWeight: 650 }}>Live 3D robot preview</h1>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          {FIXTURES.map((fixture) => (
            <button
              key={fixture.id}
              type="button"
              onClick={() => selectFixture(fixture.id)}
              aria-pressed={fixture.id === fixtureId}
              style={{
                padding: "7px 10px",
                border: `1px solid ${fixture.id === fixtureId ? "#2e6a62" : "#243646"}`,
                borderRadius: "7px",
                background: fixture.id === fixtureId ? "#16302d" : "#101a25",
                color: fixture.id === fixtureId ? "#7fe3cf" : "#a5b4c2",
                fontSize: "11px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              {fixture.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setRunning((value) => !value)}
            style={{
              padding: "7px 10px",
              border: "1px solid #2a3f52",
              borderRadius: "7px",
              background: "#101a25",
              color: "#cbd8e4",
              fontSize: "11px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {running ? "Pause" : "Run"}
          </button>
          {isGraspFixture && (
            <button
              type="button"
              onClick={playGraspDemo}
              disabled={graspPlaying}
              data-grasp-demo={graspPlaying ? "playing" : "idle"}
              style={{
                padding: "7px 10px",
                border: "1px solid #7c5c1d",
                borderRadius: "7px",
                background: graspPlaying ? "#3a2a0e" : "#241a08",
                color: "#f6c177",
                fontSize: "11px",
                fontWeight: 700,
                cursor: graspPlaying ? "default" : "pointer",
              }}
            >
              {graspPlaying ? "Grasp demo running…" : "Play grasp demo"}
            </button>
          )}
          {isParallelogramFixture && (
            <button
              type="button"
              onClick={playParallelogramDemo}
              disabled={graspPlaying}
              style={{ padding: "7px 10px", border: "1px solid #7c5c1d", borderRadius: "7px", background: graspPlaying ? "#3a2a0e" : "#241a08", color: "#f6c177", fontSize: "11px", fontWeight: 700, cursor: graspPlaying ? "default" : "pointer" }}
            >
              {graspPlaying ? "Arm sweeping…" : "Sweep arm"}
            </button>
          )}
          {isQuadrupedFixture && (
            <button
              type="button"
              onClick={playQuadrupedDemo}
              disabled={graspPlaying}
              style={{ padding: "7px 10px", border: "1px solid #7c5c1d", borderRadius: "7px", background: graspPlaying ? "#3a2a0e" : "#241a08", color: "#f6c177", fontSize: "11px", fontWeight: 700, cursor: graspPlaying ? "default" : "pointer" }}
            >
              {graspPlaying ? "Gait running…" : "Show gait"}
            </button>
          )}
          {isHandFixture && (
            <button
              type="button"
              onClick={playHandDemo}
              disabled={graspPlaying}
              data-hand-demo={graspPlaying ? "playing" : "idle"}
              style={{ padding: "7px 10px", border: "1px solid #7c5c1d", borderRadius: "7px", background: graspPlaying ? "#3a2a0e" : "#241a08", color: "#f6c177", fontSize: "11px", fontWeight: 700, cursor: graspPlaying ? "default" : "pointer" }}
            >
              {graspPlaying ? "Hand grasp running…" : "Play grasp demo"}
            </button>
          )}
          {isDeltaFixture && (
            <button
              type="button"
              onClick={playDeltaDemo}
              disabled={graspPlaying}
              data-delta-demo={graspPlaying ? "playing" : "idle"}
              style={{ padding: "7px 10px", border: "1px solid #7c5c1d", borderRadius: "7px", background: graspPlaying ? "#3a2a0e" : "#241a08", color: "#f6c177", fontSize: "11px", fontWeight: 700, cursor: graspPlaying ? "default" : "pointer" }}
            >
              {graspPlaying ? "Platform moving…" : "Move platform"}
            </button>
          )}
          {isHexapodFixture && (
            <button
              type="button"
              onClick={playHexapodDemo}
              disabled={graspPlaying}
              data-hexapod-demo={graspPlaying ? "playing" : "idle"}
              style={{ padding: "7px 10px", border: "1px solid #7c5c1d", borderRadius: "7px", background: graspPlaying ? "#3a2a0e" : "#241a08", color: "#f6c177", fontSize: "11px", fontWeight: 700, cursor: graspPlaying ? "default" : "pointer" }}
            >
              {graspPlaying ? "Walking…" : "Walk forward"}
            </button>
          )}
          {isStewartFixture && (
            <button
              type="button"
              onClick={playStewartDemo}
              disabled={graspPlaying}
              data-stewart-demo={graspPlaying ? "playing" : "idle"}
              style={{ padding: "7px 10px", border: "1px solid #7c5c1d", borderRadius: "7px", background: graspPlaying ? "#3a2a0e" : "#241a08", color: "#f6c177", fontSize: "11px", fontWeight: 700, cursor: graspPlaying ? "default" : "pointer" }}
            >
              {graspPlaying ? "Platform moving…" : "Raise & tilt platform"}
            </button>
          )}
          {isRover && (["forward", "reverse", "spin"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setDriveMode((current) => (current === mode ? "stop" : mode))}
              aria-pressed={driveMode === mode}
              style={{
                padding: "7px 10px",
                border: `1px solid ${driveMode === mode ? "#2e6a62" : "#243646"}`,
                borderRadius: "7px",
                background: driveMode === mode ? "#16302d" : "#101a25",
                color: driveMode === mode ? "#7fe3cf" : "#a5b4c2",
                fontSize: "11px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              {mode === "forward" ? "Drive forward" : mode === "reverse" ? "Drive reverse" : "Spin turn"}
            </button>
          ))}
          <span style={{ fontSize: "10px", color: status === "ready" ? "#7fe3cf" : "#f6c177" }} data-preview-status={status}>
            {status}
          </span>
        </div>
      </header>
      <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
        <RobotViewport
          key={active.id}
          model={activeModel}
          lifecycle={lifecycle}
          drives={viewportDrives}
          grippers={isGraspFixture || isParallelogramFixture ? graspGrippers : undefined}
          onViewportStatus={setStatus}
          onModelCommit={(next) => setEditedModels((current) => ({ ...current, [active.id]: next }))}
        />
      </div>
      <footer style={{ padding: "8px 18px", borderTop: "1px solid #1a2735", background: "#0a1118", fontSize: "10px", color: "#6f7e8d" }}>
        Dev fixture gallery for robot physics verification. Product access is via the project&apos;s 3D Robot tab; no robot generation UI exists yet.
      </footer>
    </main>
  );
}
