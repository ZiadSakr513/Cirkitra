"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

import type { RobotProp, Vec3 } from "../lib/robotics/schema.ts";
import type { RoboticsScene } from "../lib/robotics/scene.ts";
import type { SceneGripperDriveInput, SceneJointDriveInput } from "../lib/robotics/scene-simulation.ts";
import { createPartGroup } from "./robot-parts-three";
import type { SceneClientMessage, SceneReadyMetadata, SceneStateMessage, SceneWorkerMessage } from "./robot-scene-protocol";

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

export interface RobotSceneViewportProps {
  scene: RoboticsScene;
  drives?: Record<string, SceneJointDriveInput>;
  gripperDrives?: Record<string, SceneGripperDriveInput>;
  onStatusChange?: (status: "loading" | "ready" | "error", error?: string) => void;
}

interface SceneViewportDebugApi {
  getBodyPoses: () => Record<string, { position: Vec3; quaternion: [number, number, number, number] }>;
  getPropPoses: () => Record<string, { position: Vec3; quaternion: [number, number, number, number] }>;
  getJointStates: () => Record<string, { position: number; target: number; torqueNm: number; enabled: boolean }>;
  getLatest: () => { contacts: number; simTimeSec: number; stepsPerSecond: number; running: boolean } | null;
  setRunning: (running: boolean) => void;
  setReset: () => void;
}

export default function RobotSceneViewport({ scene, drives, gripperDrives, onStatusChange }: RobotSceneViewportProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const drivesRef = useRef(drives);
  const gripperDrivesRef = useRef(gripperDrives);
  const runningRef = useRef(true);
  const initializedRef = useRef(false);
  const sentDrivesRef = useRef("");
  const sentGripperDrivesRef = useRef("");
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [running, setRunning] = useState(true);
  const [stats, setStats] = useState({ contacts: 0, sps: 0, simTime: 0, robots: scene.robots.length, props: scene.props?.length ?? 0 });

  useEffect(() => {
    drivesRef.current = drives;
  }, [drives]);

  useEffect(() => {
    gripperDrivesRef.current = gripperDrives;
  }, [gripperDrives]);

  useEffect(() => {
    runningRef.current = running;
  }, [running]);

  useEffect(() => {
    onStatusChange?.(status, errorMessage ?? undefined);
  }, [status, errorMessage, onStatusChange]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let disposed = false;
    initializedRef.current = false;
    const setStatusBoth = (next: "loading" | "ready" | "error", message?: string) => {
      setStatus(next);
      setErrorMessage(message ?? null);
    };
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.04;
    renderer.shadowMap.enabled = true;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.domElement.className = "robot-canvas";
    stage.appendChild(renderer.domElement);

    const three = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = new RoomEnvironment();
    three.environment = pmrem.fromScene(env, 0.04).texture;
    three.environmentIntensity = 0.68;
    env.dispose();
    pmrem.dispose();
    const camera = new THREE.PerspectiveCamera(38, 1, 0.01, 100);
    camera.up.set(0, 0, 1);
    camera.position.set(0.82, -1.2, 0.86);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.target.set(0, 0, 0.12);
    controls.update();
    const resize = () => {
      const w = stage.clientWidth;
      const h = stage.clientHeight;
      if (w <= 0 || h <= 0) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(stage);

    const deck = new THREE.Mesh(new THREE.CircleGeometry(2.4, 72), new THREE.MeshStandardMaterial({ color: 0x0c1620, roughness: 0.92 }));
    deck.position.z = -0.002;
    deck.receiveShadow = true;
    three.add(deck);
    const grid = new THREE.GridHelper(4.8, 48, 0x2b4057, 0x192a3a);
    grid.rotation.x = Math.PI / 2;
    grid.position.z = 0.0005;
    three.add(grid);
    three.add(new THREE.HemisphereLight(0xbfd8ff, 0x1a2230, 0.35));
    const key = new THREE.DirectionalLight(0xfff4e6, 2.3);
    key.position.set(1.0, -1.5, 1.8);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = -2.5;
    key.shadow.camera.right = 2.5;
    key.shadow.camera.top = 2.5;
    key.shadow.camera.bottom = -2.5;
    key.shadow.camera.far = 10;
    three.add(key);
    const fill = new THREE.DirectionalLight(0x9fc6ff, 0.8);
    fill.position.set(-1.6, -0.6, 1.2);
    three.add(fill);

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
      disposables.push({ dispose: () => { visual.geometry.dispose(); visual.material.dispose(); } });
    }

    const worker = new Worker(new URL("./robot-scene.worker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;
    let latest: SceneStateMessage | null = null;
    let metadata: SceneReadyMetadata | null = null;
    let fitted = false;

    const fitCamera = () => {
      if (fitted) return;
      const bounds = new THREE.Box3();
      for (const group of linkGroups.values()) {
        group.updateMatrixWorld(true);
        bounds.expandByObject(group);
      }
      for (const group of propGroups.values()) {
        group.updateMatrixWorld(true);
        bounds.expandByObject(group);
      }
      if (bounds.isEmpty()) return;
      const center = bounds.getCenter(new THREE.Vector3());
      const size = bounds.getSize(new THREE.Vector3());
      const radius = Math.max(0.25, size.length() / 2);
      camera.near = Math.max(0.005, radius / 100);
      camera.far = Math.max(20, radius * 30);
      camera.position.set(center.x + radius * 1.45, center.y - radius * 2.0, center.z + radius * 1.45);
      controls.target.copy(center);
      controls.update();
      camera.updateProjectionMatrix();
      fitted = true;
    };

    sentDrivesRef.current = "";
    sentGripperDrivesRef.current = "";
    const postIfReady = (message: SceneClientMessage) => {
      try { worker.postMessage(message); } catch { /* worker gone */ }
    };
    const syncDrives = (force = false) => {
      if (!metadata) return;
      const jointSignature = JSON.stringify(drivesRef.current ?? {});
      if (force || jointSignature !== sentDrivesRef.current) {
        sentDrivesRef.current = jointSignature;
        postIfReady({ type: "setJointDrives", drives: drivesRef.current ?? {} });
      }
      const gripperSignature = JSON.stringify(gripperDrivesRef.current ?? {});
      if (force || gripperSignature !== sentGripperDrivesRef.current) {
        sentGripperDrivesRef.current = gripperSignature;
        postIfReady({ type: "setGripperDrives", gripperDrives: gripperDrivesRef.current ?? {} });
      }
    };

    worker.onmessage = (event: MessageEvent<SceneWorkerMessage>) => {
      if (disposed) return;
      const message = event.data;
      if (message.type === "error") {
        setStatusBoth("error", message.message);
        return;
      }
      if (message.type === "ready") {
        metadata = message.metadata;
        initializedRef.current = true;
        sentDrivesRef.current = "";
        sentGripperDrivesRef.current = "";
        syncDrives(true);
        postIfReady({ type: "setRunning", running: runningRef.current });
        setStatusBoth("ready");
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
      if (!fitted) fitCamera();
      if (message.forceUpdate || Math.random() < 0.15) {
        setStats((previous) => {
          const next = { ...previous, contacts: message.contacts, sps: Math.round(message.stepsPerSecond), simTime: message.simTimeSec };
          return Math.abs(previous.contacts - next.contacts) > 0 || previous.sps !== next.sps || Math.abs(previous.simTime - next.simTime) > 0.15 ? next : previous;
        });
      }
    };
    worker.onerror = (event) => {
      if (disposed) return;
      setStatusBoth("error", event.message || "The scene physics worker failed to start.");
    };
    const init: SceneClientMessage = {
      type: "init",
      scene,
      running: runningRef.current,
      drives: drivesRef.current,
      gripperDrives: gripperDrivesRef.current,
    };
    postIfReady(init);

    const api: SceneViewportDebugApi = {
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
      getJointStates: () => {
        const out: Record<string, { position: number; target: number; torqueNm: number; enabled: boolean }> = {};
        if (!latest || !metadata) return out;
        const buffer = latest.jointStateBuffer;
        metadata.jointKeys.forEach((key, index) => {
          const offset = index * 4;
          out[key] = { position: buffer[offset]!, target: buffer[offset + 1]!, torqueNm: buffer[offset + 2]!, enabled: buffer[offset + 3] === 1 };
        });
        return out;
      },
      getLatest: () => latest ? { contacts: latest.contacts, simTimeSec: latest.simTimeSec, stepsPerSecond: latest.stepsPerSecond, running: latest.running } : null,
      setRunning: (next: boolean) => {
        runningRef.current = next;
        setRunning(next);
        postIfReady({ type: "setRunning", running: next });
      },
      setReset: () => postIfReady({ type: "reset" }),
    };
    (window as unknown as { __cirkitraSceneViewport?: SceneViewportDebugApi }).__cirkitraSceneViewport = api;

    let frame = 0;
    const render = () => {
      controls.update();
      renderer.render(three, camera);
      frame = requestAnimationFrame(render);
    };
    frame = requestAnimationFrame(render);

    return () => {
      disposed = true;
      initializedRef.current = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.dispose();
      worker.onmessage = null;
      worker.onerror = null;
      try { worker.postMessage({ type: "shutdown" } satisfies SceneClientMessage); } catch { /* gone */ }
      worker.terminate();
      workerRef.current = null;
      delete (window as unknown as { __cirkitraSceneViewport?: SceneViewportDebugApi }).__cirkitraSceneViewport;
      for (const item of disposables) item.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === stage) stage.removeChild(renderer.domElement);
    };
  }, [scene]);

  useEffect(() => {
    if (!initializedRef.current || !workerRef.current) return;
    const signature = JSON.stringify(drives ?? {});
    if (signature === sentDrivesRef.current) return;
    sentDrivesRef.current = signature;
    try {
      workerRef.current.postMessage({ type: "setJointDrives", drives: drives ?? {} } satisfies SceneClientMessage);
    } catch { /* not ready */ }
  }, [drives]);

  useEffect(() => {
    if (!initializedRef.current || !workerRef.current) return;
    const signature = JSON.stringify(gripperDrives ?? {});
    if (signature === sentGripperDrivesRef.current) return;
    sentGripperDrivesRef.current = signature;
    try {
      workerRef.current.postMessage({ type: "setGripperDrives", gripperDrives: gripperDrives ?? {} } satisfies SceneClientMessage);
    } catch { /* not ready */ }
  }, [gripperDrives]);

  useEffect(() => {
    if (!initializedRef.current || !workerRef.current) return;
    try {
      workerRef.current.postMessage({ type: "setRunning", running } satisfies SceneClientMessage);
    } catch { /* not ready */ }
  }, [running]);

  const resetScene = () => {
    try { workerRef.current?.postMessage({ type: "reset" } satisfies SceneClientMessage); } catch { /* not ready */ }
  };

  return (
    <div className="robot-scene-viewport" data-robot-scene-viewport="true" style={{ position: "relative", width: "100%", height: "100%" }}>
      <div ref={stageRef} style={{ width: "100%", height: "100%" }} />
      <div
        style={{
          position: "absolute",
          left: 12,
          bottom: 12,
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "7px 10px",
          borderRadius: 9,
          border: "1px solid rgba(94,234,212,0.25)",
          background: "rgba(7,12,18,0.82)",
          color: "#cbd8e4",
          fontSize: 11,
          pointerEvents: "auto",
        }}
      >
        <button
          type="button"
          onClick={() => setRunning((value) => !value)}
          style={{ padding: "4px 8px", borderRadius: 6, border: "1px solid #2a3f52", background: "#101a25", color: "#cbd8e4", fontSize: 11, cursor: "pointer" }}
        >
          {running ? "Pause" : "Run"}
        </button>
        <button
          type="button"
          onClick={resetScene}
          style={{ padding: "4px 8px", borderRadius: 6, border: "1px solid #2a3f52", background: "#101a25", color: "#cbd8e4", fontSize: 11, cursor: "pointer" }}
        >
          Reset
        </button>
        <span data-scene-status={status}>{status === "ready" ? `Live 3D physics · ${stats.sps} steps/s · ${stats.contacts} contacts` : status}</span>
      </div>
      {errorMessage && (
        <div role="alert" style={{ position: "absolute", inset: 16, display: "grid", placeItems: "center", color: "#fca5a5", background: "rgba(7,12,18,0.7)" }}>
          {errorMessage}
        </div>
      )}
    </div>
  );
}
