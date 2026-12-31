"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

import { TWO_ARM_WORKCELL_SCENE } from "../../../lib/robotics/fixtures.ts";
import type { RobotProp, Vec3 } from "../../../lib/robotics/schema.ts";
import type { RoboticsScene } from "../../../lib/robotics/scene.ts";
import { createPartGroup } from "../../robot-parts-three";
import type { SceneClientMessage, SceneStateMessage, SceneWorkerMessage } from "../../robot-scene-protocol";

const PROP_COLORS: Record<string, number> = { box: 0xc98a4b, cylinder: 0x3f8f9a, sphere: 0xd97706, fixed: 0x64748b };

function createPropGroup(prop: RobotProp): { group: THREE.Group; geometry: THREE.BufferGeometry; material: THREE.Material } {
  const geometry = prop.shape === "box"
    ? new THREE.BoxGeometry(prop.size![0], prop.size![1], prop.size![2])
    : prop.shape === "cylinder"
      ? new THREE.CylinderGeometry(prop.radius!, prop.radius!, prop.height!, 32).rotateX(Math.PI / 2)
      : new THREE.SphereGeometry(prop.radius!, 24, 18);
  const material = new THREE.MeshStandardMaterial({ color: prop.fixed ? PROP_COLORS.fixed : PROP_COLORS[prop.shape], roughness: prop.fixed ? 0.85 : 0.62, metalness: 0.04 });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const group = new THREE.Group();
  group.add(mesh);
  const rotation = prop.rotationDeg ?? [0, 0, 0];
  group.position.set(prop.position[0], prop.position[1], prop.position[2]);
  group.rotation.set(
    THREE.MathUtils.degToRad(rotation[0] ?? 0),
    THREE.MathUtils.degToRad(rotation[1] ?? 0),
    THREE.MathUtils.degToRad(rotation[2] ?? 0),
    "ZYX",
  );
  return { group, geometry, material };
}

export default function ScenePreview() {
  const scene = TWO_ARM_WORKCELL_SCENE as RoboticsScene;
  const stageRef = useRef<HTMLDivElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const [running, setRunning] = useState(true);
  const [status, setStatus] = useState("loading");
  const [stats, setStats] = useState({ contacts: 0, sps: 0, mode: "retracted" as "retracted" | "reaching" });

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let disposed = false;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.04;
    renderer.shadowMap.enabled = true;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const resize = () => {
      const w = stage.clientWidth; const h = stage.clientHeight;
      if (w <= 0 || h <= 0) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    renderer.domElement.className = "robot-canvas";
    stage.appendChild(renderer.domElement);

    const three = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = new RoomEnvironment();
    three.environment = pmrem.fromScene(env, 0.04).texture;
    three.environmentIntensity = 0.68;
    env.dispose(); pmrem.dispose();
    const camera = new THREE.PerspectiveCamera(36, 1, 0.01, 50);
    camera.up.set(0, 0, 1);
    camera.position.set(0.82, -1.2, 0.86);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.target.set(0, 0.02, 0.12);
    controls.update();
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(stage);

    const deck = new THREE.Mesh(new THREE.CircleGeometry(0.95, 72), new THREE.MeshStandardMaterial({ color: 0x0c1620, roughness: 0.92 }));
    deck.position.z = -0.0015; deck.receiveShadow = true; three.add(deck);
    const grid = new THREE.GridHelper(1.9, 26, 0x2b4057, 0x192a3a);
    grid.rotation.x = Math.PI / 2; grid.position.z = 0.0005; three.add(grid);
    three.add(new THREE.HemisphereLight(0xbfd8ff, 0x1a2230, 0.35));
    const key = new THREE.DirectionalLight(0xfff4e6, 2.3);
    key.position.set(1.0, -1.5, 1.8); key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = -1; key.shadow.camera.right = 1; key.shadow.camera.top = 1; key.shadow.camera.bottom = -1; key.shadow.camera.far = 6;
    three.add(key);
    const fill = new THREE.DirectionalLight(0x9fc6ff, 0.8); fill.position.set(-1.6, -0.6, 1.2); three.add(fill);

    const linkGroups = new Map<string, THREE.Group>();
    const propGroups = new Map<string, THREE.Group>();
    const disposables: Array<{ dispose: () => void }> = [];
    for (const entry of scene.robots) {
      for (const link of entry.robot.links) {
        const group = new THREE.Group();
        for (const part of link.parts) group.add(createPartGroup(part, { meshAssets: entry.robot.meshAssets }));
        group.position.set(entry.position[0], entry.position[1], entry.position[2]);
        three.add(group);
        linkGroups.set(`${entry.id}:${link.id}`, group);
      }
    }
    for (const prop of scene.props ?? []) {
      const visual = createPropGroup(prop);
      three.add(visual.group);
      propGroups.set(prop.id, visual.group);
      disposables.push(visual.geometry, visual.material);
    }

    const worker = new Worker(new URL("../../robot-scene.worker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;
    let latest: SceneStateMessage | null = null;
    let metadata: { bodyKeys: string[]; propIds: string[]; jointKeys: string[] } | null = null;
    const driveSet = (mode: "retracted" | "reaching") => {
      const next: Record<string, { targetDeg: number; enabled: boolean }> = {};
      for (const entry of scene.robots) {
        next[`${entry.id}:waist`] = { targetDeg: 0, enabled: true };
        next[`${entry.id}:shoulder`] = { targetDeg: mode === "reaching" ? 60 : 0, enabled: true };
        next[`${entry.id}:elbow`] = { targetDeg: mode === "reaching" ? 72 : 90, enabled: true };
      }
      return next;
    };
    worker.onmessage = (event: MessageEvent<SceneWorkerMessage>) => {
      if (disposed) return;
      const message = event.data;
      if (message.type === "error") { setStatus("error"); return; }
      if (message.type === "ready") {
        metadata = message.metadata;
        setStatus("ready");
        return;
      }
      latest = message;
      if (!metadata) return;
      message.bodyPoseBuffer.forEach((_, index, buffer) => {
        if (index % 7 !== 0) return;
        const key = metadata!.bodyKeys[index / 7];
        const group = key ? linkGroups.get(key) : undefined;
        if (!group) return;
        group.position.set(buffer[index]!, buffer[index + 1]!, buffer[index + 2]!);
        group.quaternion.set(buffer[index + 4]!, buffer[index + 5]!, buffer[index + 6]!, buffer[index + 3]!);
      });
      message.propPoseBuffer.forEach((_, index, buffer) => {
        if (index % 7 !== 0) return;
        const key = metadata!.propIds[index / 7];
        const group = key ? propGroups.get(key) : undefined;
        if (!group) return;
        group.position.set(buffer[index]!, buffer[index + 1]!, buffer[index + 2]!);
        group.quaternion.set(buffer[index + 4]!, buffer[index + 5]!, buffer[index + 6]!, buffer[index + 3]!);
      });
      if (message.forceUpdate || Math.random() < 0.2) {
        setStats((prev) => ({ ...prev, contacts: message.contacts, sps: Math.round(message.stepsPerSecond) }));
      }
    };
    const init: SceneClientMessage = { type: "init", scene, running: true, drives: driveSet("retracted") };
    worker.postMessage(init);

    const api = {
      getBodyPoses: () => {
        const out: Record<string, { position: Vec3; quaternion: [number, number, number, number] }> = {};
        for (const [key, group] of linkGroups) {
          out[key] = { position: [group.position.x, group.position.y, group.position.z], quaternion: [group.quaternion.w, group.quaternion.x, group.quaternion.y, group.quaternion.z] };
        }
        return out;
      },
      getPropPoses: () => {
        const out: Record<string, { position: Vec3; quaternion: [number, number, number, number] }> = {};
        for (const [key, group] of propGroups) {
          out[key] = { position: [group.position.x, group.position.y, group.position.z], quaternion: [group.quaternion.w, group.quaternion.x, group.quaternion.y, group.quaternion.z] };
        }
        return out;
      },
      getLatest: () => (latest ? { contacts: latest.contacts, simTimeSec: latest.simTimeSec, jointKeys: metadata?.jointKeys ?? [] } : null),
    };
    (window as unknown as { __cirkitraSceneViewport?: typeof api }).__cirkitraSceneViewport = api;
    (window as unknown as { __cirkitraSceneDrive?: (mode: "retracted" | "reaching") => void }).__cirkitraSceneDrive = (mode) => {
      const command: SceneClientMessage = { type: "setJointDrives", drives: driveSet(mode) };
      worker.postMessage(command);
      setStats((prev) => ({ ...prev, mode }));
    };

    let frame = 0;
    const render = () => {
      controls.update();
      renderer.render(three, camera);
      frame = requestAnimationFrame(render);
    };
    frame = requestAnimationFrame(render);

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.dispose();
      worker.onmessage = null;
      const shutdown: SceneClientMessage = { type: "shutdown" };
      try { worker.postMessage(shutdown); } catch { /* gone */ }
      worker.terminate();
      workerRef.current = null;
      delete (window as unknown as { __cirkitraSceneViewport?: unknown }).__cirkitraSceneViewport;
      delete (window as unknown as { __cirkitraSceneDrive?: unknown }).__cirkitraSceneDrive;
      for (const item of disposables) item.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === stage) stage.removeChild(renderer.domElement);
    };
  }, [scene]);

  const post = (message: SceneClientMessage) => workerRef.current?.postMessage(message);

  return (
    <main style={{ height: "100vh", display: "flex", flexDirection: "column", background: "#070c12", color: "#dbe5ee", fontFamily: "ui-sans-serif, system-ui, sans-serif" }}>
      <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "10px 16px", borderBottom: "1px solid #1a2735", background: "#0a1118", flexWrap: "wrap" }}>
        <div>
          <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.12em", textTransform: "uppercase", color: "#5eead4" }}>Phase 9D lab · dev only</span>
          <h1 style={{ margin: "2px 0 0", fontSize: 16 }}>{scene.name} — {scene.robots.length} robots, {scene.props?.length ?? 0} props</h1>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <button type="button" onClick={() => { const next = !running; setRunning(next); post({ type: "setRunning", running: next }); }} style={{ padding: "7px 10px", border: "1px solid #2a3f52", borderRadius: 7, background: "#101a25", color: "#cbd8e4", fontSize: 11, fontWeight: 600, cursor: "pointer" }}>{running ? "Pause" : "Run"}</button>
          <button type="button" onClick={() => post({ type: "reset" })} style={{ padding: "7px 10px", border: "1px solid #2a3f52", borderRadius: 7, background: "#101a25", color: "#cbd8e4", fontSize: 11, fontWeight: 600, cursor: "pointer" }}>Reset</button>
          <button type="button" onClick={() => { (window as unknown as { __cirkitraSceneDrive?: (mode: "retracted" | "reaching") => void }).__cirkitraSceneDrive?.("reaching"); }} style={{ padding: "7px 10px", border: "1px solid #7c5c1d", borderRadius: 7, background: "#241a08", color: "#f6c177", fontSize: 11, fontWeight: 700, cursor: "pointer" }}>Reach prop</button>
          <button type="button" onClick={() => { (window as unknown as { __cirkitraSceneDrive?: (mode: "retracted" | "reaching") => void }).__cirkitraSceneDrive?.("retracted"); }} style={{ padding: "7px 10px", border: "1px solid #2a3f52", borderRadius: 7, background: "#101a25", color: "#cbd8e4", fontSize: 11, fontWeight: 600, cursor: "pointer" }}>Retract</button>
          <span data-scene-status={status} data-scene-contacts={stats.contacts} data-scene-sps={stats.sps} style={{ fontSize: 10, color: status === "ready" ? "#7fe3cf" : "#f6c177" }}>{status} · contacts {stats.contacts} · {stats.sps} steps/s · {stats.mode}</span>
        </div>
      </header>
      <div ref={stageRef} style={{ position: "relative", flex: 1, minHeight: 0 }} />
    </main>
  );
}
