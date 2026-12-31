"use client";

import dynamic from "next/dynamic";
import { useState } from "react";

import { ARM_3DOF, ARM_4DOF_GRIPPER, CARTESIAN_3DOF, PAN_TILT_2DOF, ROVER_2WD, ROVER_4WD, SCARA_4DOF, TWIN_ARM_TURRET } from "../../../lib/robotics/fixtures.ts";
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
];

export default function RobotFixturePreview() {
  const [fixtureId, setFixtureId] = useState(FIXTURES[1].id);
  const [status, setStatus] = useState<RobotViewportStatus>("loading");
  const [editedModels, setEditedModels] = useState<Record<string, RoboticsProject>>({});
  const active = FIXTURES.find((fixture) => fixture.id === fixtureId) ?? FIXTURES[0];
  const activeModel = editedModels[active.id] ?? active.model;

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
              onClick={() => setFixtureId(fixture.id)}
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
          <span style={{ fontSize: "10px", color: status === "ready" ? "#7fe3cf" : "#f6c177" }} data-preview-status={status}>
            {status}
          </span>
        </div>
      </header>
      <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
        <RobotViewport
          key={active.id}
          model={activeModel}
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
