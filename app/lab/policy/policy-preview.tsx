"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";

import { ARM_3DOF } from "../../../lib/robotics/fixtures.ts";
import type { PolicyRolloutResult } from "../../../lib/robotics/policy.ts";
import { ARM_POSE_POLICY } from "../../../lib/robotics/policy-samples.ts";
import type { RobotViewportStatus } from "../../robot-viewport";

const RobotViewport = dynamic(() => import("../../robot-viewport"), {
  ssr: false,
  loading: () => <div className="robot-fallback" role="status">Loading 3D view…</div>,
});

export default function PolicyPreview() {
  const [result, setResult] = useState<PolicyRolloutResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<RobotViewportStatus>("loading");
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [resetToken, setResetToken] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/robot/policy-rollout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ robotId: "arm-3dof", policy: ARM_POSE_POLICY, steps: 1200, controlEverySteps: 20, recordEverySteps: 40 }),
    })
      .then(async (response) => {
        const body = await response.json() as PolicyRolloutResult & { error?: string };
        if (!response.ok) throw new Error(body.error || `Policy rollout failed (${response.status}).`);
        return body;
      })
      .then((body) => {
        if (cancelled) return;
        setResult(body);
        setCursor(0);
        setError(null);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(reason instanceof Error ? reason.message : String(reason));
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!result || !playing) return;
    const timer = setInterval(() => {
      setCursor((previous) => (previous + 1) % result.trajectory.length);
    }, 180);
    return () => clearInterval(timer);
  }, [result, playing]);

  const sample = result?.trajectory[cursor] ?? null;
  const drives = useMemo(() => {
    if (!sample) return undefined;
    const next: Record<string, { targetDeg: number; enabled: boolean }> = {};
    for (const [jointId, value] of Object.entries(sample.targets)) next[jointId] = { targetDeg: value, enabled: true };
    return next;
  }, [sample]);

  const lifecycle = useMemo(
    () => ({
      running: true,
      playbackSpeed: 1,
      resetToken,
      onToggleRunning: () => undefined,
      onResetPose: () => {
        setCursor(0);
        setResetToken((token) => token + 1);
      },
    }),
    [resetToken],
  );

  const exportTrajectory = () => {
    if (!result) return;
    const blob = new Blob([JSON.stringify({ policy: result.policyName, robot: result.robotName, digest: result.digest, trajectory: result.trajectory }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "policy-trajectory.json";
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <main style={{ height: "100vh", display: "flex", flexDirection: "column", background: "#070c12", color: "#dbe5ee", fontFamily: "ui-sans-serif, system-ui, sans-serif" }}>
      <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "10px 16px", borderBottom: "1px solid #1a2735", background: "#0a1118", flexWrap: "wrap" }}>
        <div>
          <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.12em", textTransform: "uppercase", color: "#5eead4" }}>Phase 9E lab · dev only</span>
          <h1 style={{ margin: "2px 0 0", fontSize: 16 }}>Policy playback — {ARM_POSE_POLICY.name} on {ARM_3DOF.name}</h1>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <button type="button" onClick={() => setPlaying((value) => !value)} disabled={!result} data-policy-playing={playing ? "1" : "0"} style={{ padding: "7px 10px", border: "1px solid #2a3f52", borderRadius: 7, background: "#101a25", color: "#cbd8e4", fontSize: 11, fontWeight: 600, cursor: "pointer" }}>{playing ? "Pause policy" : "Play policy"}</button>
          <button type="button" onClick={() => { setCursor(0); setResetToken((token) => token + 1); }} disabled={!result} style={{ padding: "7px 10px", border: "1px solid #2a3f52", borderRadius: 7, background: "#101a25", color: "#cbd8e4", fontSize: 11, fontWeight: 600, cursor: "pointer" }}>Restart</button>
          <button type="button" onClick={exportTrajectory} disabled={!result} style={{ padding: "7px 10px", border: "1px solid #7c5c1d", borderRadius: 7, background: "#241a08", color: "#f6c177", fontSize: 11, fontWeight: 700, cursor: "pointer" }}>Export trajectory</button>
          <span data-policy-status={error ? "error" : result ? "ready" : loading ? "loading" : "idle"} data-policy-sample={cursor} data-policy-digest={result?.digest ?? ""} style={{ fontSize: 10, color: error ? "#fb7185" : result ? "#7fe3cf" : "#f6c177" }}>
            {error ? `error: ${error}` : result ? `${result.trajectory.length} samples · ${result.stable ? "stable" : "unstable"} · ${result.digest}` : "loading rollout…"}
          </span>
        </div>
      </header>
      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
        <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
          <RobotViewport
            model={ARM_3DOF}
            lifecycle={lifecycle}
            drives={drives}
            onViewportStatus={setStatus}
          />
        </div>
        <aside style={{ width: 260, borderLeft: "1px solid #1a2735", background: "#0a1118", padding: 14, fontSize: 11, lineHeight: 1.55 }}>
          <div style={{ fontWeight: 700, color: "#7fe3cf", marginBottom: 6 }}>Playback telemetry</div>
          <div>viewport: {status}</div>
          <div>policy: {ARM_POSE_POLICY.name}</div>
          <div>rollout steps: {result?.steps ?? "—"}</div>
          <div>current sample: {result ? `${cursor + 1}/${result.trajectory.length}` : "—"}</div>
          <div>sim time: {sample ? `${sample.timeSec.toFixed(2)} s` : "—"}</div>
          <div>contacts: {sample?.contacts ?? "—"}</div>
          <div style={{ marginTop: 8, fontWeight: 700, color: "#f6c177" }}>Policy targets (native)</div>
          {sample ? Object.entries(sample.targets).map(([jointId, value]) => (
            <div key={jointId} style={{ display: "flex", justifyContent: "space-between" }}><span>{jointId}</span><span>{value.toFixed(2)}</span></div>
          )) : <div>—</div>}
          <div style={{ marginTop: 10, color: "#8aa0b5" }}>
            The rollout is computed headlessly by the server policy evaluator (declarative JSON MLP only, bounded weight/steps limits). The 3D viewport replays the exported joint-target trajectory with Live 3D physics.
          </div>
        </aside>
      </div>
    </main>
  );
}
