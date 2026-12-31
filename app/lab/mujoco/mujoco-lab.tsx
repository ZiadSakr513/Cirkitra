"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

import { LAB_ARM } from "../../../lib/robotics/lab-spike.ts";
import type {
  LabClientMessage,
  LabReadyMessage,
  LabStateSnapshot,
  LabWorkerMessage,
} from "./protocol.ts";
import styles from "./mujoco-lab.module.css";

type LabStatus = "loading" | "ready" | "error";
type ReadyInfo = Omit<LabReadyMessage, "type">;

interface TargetConfig {
  shoulderDeg: number;
  elbowDeg: number;
  torqueLimitNm: number;
}

function formatNumber(value: number | undefined, digits: number, suffix = ""): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  return `${value.toFixed(digits)}${suffix}`;
}

function addMesh(
  parent: THREE.Object3D,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  position: [number, number, number],
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(position[0], position[1], position[2]);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

export function MuJoCoLab() {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const latestStateRef = useRef<LabStateSnapshot | null>(null);
  const lastUiUpdateRef = useRef(0);
  const configRef = useRef<TargetConfig>({
    shoulderDeg: LAB_ARM.defaultTargetDeg.shoulder,
    elbowDeg: LAB_ARM.defaultTargetDeg.elbow,
    torqueLimitNm: LAB_ARM.torqueLimit.default,
  });
  const gravityRef = useRef(true);

  const [status, setStatus] = useState<LabStatus>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [readyInfo, setReadyInfo] = useState<ReadyInfo | null>(null);
  const [telemetry, setTelemetry] = useState<LabStateSnapshot | null>(null);
  const [shoulderTarget, setShoulderTarget] = useState<number>(LAB_ARM.defaultTargetDeg.shoulder);
  const [elbowTarget, setElbowTarget] = useState<number>(LAB_ARM.defaultTargetDeg.elbow);
  const [torqueLimit, setTorqueLimit] = useState<number>(LAB_ARM.torqueLimit.default);
  const [gravityEnabled, setGravityEnabled] = useState(true);

  const postTargets = useCallback((next: TargetConfig) => {
    configRef.current = next;
    const message: LabClientMessage = {
      type: "setTargets",
      shoulderDeg: next.shoulderDeg,
      elbowDeg: next.elbowDeg,
      torqueLimitNm: next.torqueLimitNm,
    };
    workerRef.current?.postMessage(message);
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    let disposed = false;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    } catch {
      queueMicrotask(() => {
        if (disposed) return;
        setStatus("error");
        setErrorMessage("WebGL is unavailable in this browser.");
      });
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(Math.max(stage.clientWidth, 1), Math.max(stage.clientHeight, 1), false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.04;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.domElement.className = styles.canvas;
    renderer.domElement.setAttribute("aria-label", "MuJoCo lab 3D viewport");
    renderer.domElement.setAttribute("role", "img");
    stage.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x070c12);
    scene.fog = new THREE.Fog(0x070c12, 3.2, 6.5);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnvironment = new RoomEnvironment();
    const environmentTexture = pmrem.fromScene(roomEnvironment, 0.04).texture;
    scene.environment = environmentTexture;
    scene.environmentIntensity = 0.58;
    roomEnvironment.dispose();
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(38, Math.max(stage.clientWidth, 1) / Math.max(stage.clientHeight, 1), 0.02, 30);
    camera.up.set(0, 0, 1);
    camera.position.set(0.66, -0.82, 0.48);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.screenSpacePanning = true;
    controls.minDistance = 0.35;
    controls.maxDistance = 3.2;
    controls.minPolarAngle = 0.12;
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.target.set(0.05, 0, 0.24);
    controls.update();

    const hemisphere = new THREE.HemisphereLight(0xcfe4ff, 0x1a2634, 0.85);
    scene.add(hemisphere);
    const keyLight = new THREE.DirectionalLight(0xfff1df, 2.7);
    keyLight.position.set(0.9, -1.2, 1.6);
    keyLight.target.position.set(0, 0, 0.2);
    keyLight.castShadow = true;
    const shadowSize = window.matchMedia?.("(pointer: coarse)").matches ? 1024 : 2048;
    keyLight.shadow.mapSize.set(shadowSize, shadowSize);
    keyLight.shadow.camera.near = 0.1;
    keyLight.shadow.camera.far = 5;
    keyLight.shadow.camera.left = -0.9;
    keyLight.shadow.camera.right = 0.9;
    keyLight.shadow.camera.top = 0.9;
    keyLight.shadow.camera.bottom = -0.9;
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.012;
    scene.add(keyLight, keyLight.target);
    const fillLight = new THREE.DirectionalLight(0x9cc4ff, 0.9);
    fillLight.position.set(-1.2, -0.5, 0.8);
    scene.add(fillLight);
    const rimLight = new THREE.DirectionalLight(0x7dd3fc, 1.5);
    rimLight.position.set(-0.8, 1.1, 0.9);
    scene.add(rimLight);

    const deckGeometry = new THREE.CircleGeometry(1.18, 96);
    const deckMaterial = new THREE.MeshStandardMaterial({ color: 0x101b26, roughness: 0.9, metalness: 0.08 });
    const deck = new THREE.Mesh(deckGeometry, deckMaterial);
    deck.position.set(0, 0, -0.001);
    deck.receiveShadow = true;
    scene.add(deck);
    const rimGeometry = new THREE.TorusGeometry(1.18, 0.004, 8, 96);
    const rimMaterial = new THREE.MeshStandardMaterial({ color: 0x223242, roughness: 0.55, metalness: 0.45 });
    const rim = new THREE.Mesh(rimGeometry, rimMaterial);
    rim.position.set(0, 0, 0.0005);
    scene.add(rim);
    const grid = new THREE.GridHelper(1.6, 16, 0x29425a, 0x172737);
    grid.rotation.x = Math.PI / 2;
    grid.position.z = 0.0008;
    const gridMaterial = grid.material as THREE.Material;
    gridMaterial.transparent = true;
    gridMaterial.opacity = 0.35;
    gridMaterial.depthWrite = false;
    scene.add(grid);

    const darkMetal = new THREE.MeshStandardMaterial({ color: 0x435266, metalness: 0.6, roughness: 0.42 });
    const aluminum = new THREE.MeshStandardMaterial({ color: 0xa8b2bd, metalness: 0.82, roughness: 0.3 });
    const aluminumDark = new THREE.MeshStandardMaterial({ color: 0x7f8b98, metalness: 0.8, roughness: 0.34 });
    const steel = new THREE.MeshStandardMaterial({ color: 0xc7d0da, metalness: 0.9, roughness: 0.22 });
    const accent = new THREE.MeshStandardMaterial({ color: 0xe49a38, metalness: 0.55, roughness: 0.28 });

    // Fixed pedestal visuals matching the MJCF pedestal/shoulder anchor.
    addMesh(scene, new THREE.CylinderGeometry(0.12, 0.13, 0.016, 48), darkMetal, [0, 0, 0.008]);
    addMesh(scene, new THREE.CylinderGeometry(0.06, 0.072, 0.086, 40), darkMetal, [0, 0, 0.059]);
    addMesh(scene, new THREE.CylinderGeometry(0.045, 0.052, 0.022, 32), aluminumDark, [0, 0, 0.113]);
    addMesh(scene, new THREE.CylinderGeometry(0.03, 0.034, 0.026, 32), steel, [0, 0, 0.13]);

    const upperArmGroup = new THREE.Group();
    upperArmGroup.name = LAB_ARM.bodies.upperArm;
    upperArmGroup.visible = false;
    scene.add(upperArmGroup);
    const upperGeometry = new THREE.CapsuleGeometry(0.018, 0.204, 12, 28);
    upperGeometry.rotateX(Math.PI / 2);
    addMesh(upperArmGroup, upperGeometry, aluminum, [0, 0, 0.12]);
    addMesh(upperArmGroup, new THREE.CylinderGeometry(0.03, 0.03, 0.05, 32), darkMetal, [0, 0, 0]);
    addMesh(upperArmGroup, new THREE.CylinderGeometry(0.012, 0.012, 0.056, 18), steel, [0, 0, 0]);
    addMesh(upperArmGroup, new THREE.CylinderGeometry(0.027, 0.027, 0.048, 32), darkMetal, [0, 0, 0.24]);
    addMesh(upperArmGroup, new THREE.CylinderGeometry(0.011, 0.011, 0.054, 18), steel, [0, 0, 0.24]);

    const forearmGroup = new THREE.Group();
    forearmGroup.name = LAB_ARM.bodies.forearm;
    forearmGroup.visible = false;
    scene.add(forearmGroup);
    const forearmGeometry = new THREE.CapsuleGeometry(0.015, 0.21, 12, 28);
    forearmGeometry.rotateX(Math.PI / 2);
    addMesh(forearmGroup, forearmGeometry, aluminumDark, [0, 0, 0.12]);
    addMesh(forearmGroup, new THREE.CylinderGeometry(0.023, 0.023, 0.028, 28).rotateX(Math.PI / 2), darkMetal, [0, 0, 0.205]);
    addMesh(forearmGroup, new THREE.SphereGeometry(0.024, 28, 20), accent, [0, 0, 0.24]);

    const resize = () => {
      const width = stage.clientWidth;
      const height = stage.clientHeight;
      if (width <= 0 || height <= 0) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(stage);
    resize();

    const worker = new Worker(new URL("./physics.worker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;

    const sendConfig = () => {
      const config = configRef.current;
      const targetsMessage: LabClientMessage = {
        type: "setTargets",
        shoulderDeg: config.shoulderDeg,
        elbowDeg: config.elbowDeg,
        torqueLimitNm: config.torqueLimitNm,
      };
      worker.postMessage(targetsMessage);
      const gravityMessage: LabClientMessage = { type: "setGravity", enabled: gravityRef.current };
      worker.postMessage(gravityMessage);
    };

    worker.onmessage = (event: MessageEvent<LabWorkerMessage>) => {
      if (disposed) return;
      const message = event.data;
      if (message.type === "ready") {
        setReadyInfo({
          loadMs: message.loadMs,
          compileMs: message.compileMs,
          timeStepSeconds: message.timeStepSeconds,
          modelName: message.modelName,
        });
        setStatus("ready");
        sendConfig();
        return;
      }
      if (message.type === "error") {
        setStatus("error");
        setErrorMessage(message.message);
        return;
      }
      latestStateRef.current = message;
      const now = performance.now();
      if (now - lastUiUpdateRef.current >= 80) {
        lastUiUpdateRef.current = now;
        setTelemetry(message);
      }
    };
    worker.onerror = (event) => {
      if (disposed) return;
      setStatus("error");
      setErrorMessage(event.message || "The MuJoCo physics worker failed to start.");
    };

    let animationFrame = 0;
    const render = () => {
      controls.update();
      const latest = latestStateRef.current;
      if (latest) {
        const upper = latest.bodies[LAB_ARM.bodies.upperArm];
        if (upper) {
          upperArmGroup.visible = true;
          upperArmGroup.position.fromArray(upper.position);
          upperArmGroup.quaternion.set(
            upper.quaternion[1],
            upper.quaternion[2],
            upper.quaternion[3],
            upper.quaternion[0],
          );
        }
        const forearm = latest.bodies[LAB_ARM.bodies.forearm];
        if (forearm) {
          forearmGroup.visible = true;
          forearmGroup.position.fromArray(forearm.position);
          forearmGroup.quaternion.set(
            forearm.quaternion[1],
            forearm.quaternion[2],
            forearm.quaternion[3],
            forearm.quaternion[0],
          );
        }
      }
      renderer.render(scene, camera);
      animationFrame = requestAnimationFrame(render);
    };
    animationFrame = requestAnimationFrame(render);

    return () => {
      disposed = true;
      cancelAnimationFrame(animationFrame);
      resizeObserver.disconnect();
      controls.dispose();
      worker.onmessage = null;
      worker.onerror = null;
      try {
        const shutdown: LabClientMessage = { type: "shutdown" };
        worker.postMessage(shutdown);
      } catch {
        // worker may already be gone
      }
      worker.terminate();
      if (workerRef.current === worker) workerRef.current = null;
      latestStateRef.current = null;
      environmentTexture.dispose();
      grid.geometry.dispose();
      gridMaterial.dispose();
      keyLight.shadow.dispose();
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          for (const material of materials) material.dispose();
        }
      });
      renderer.dispose();
      if (renderer.domElement.parentElement === stage) stage.removeChild(renderer.domElement);
    };
  }, []);

  const handleShoulderChange = (value: number) => {
    setShoulderTarget(value);
    postTargets({ ...configRef.current, shoulderDeg: value });
  };
  const handleElbowChange = (value: number) => {
    setElbowTarget(value);
    postTargets({ ...configRef.current, elbowDeg: value });
  };
  const handleTorqueChange = (value: number) => {
    setTorqueLimit(value);
    postTargets({ ...configRef.current, torqueLimitNm: value });
  };
  const handleGravityChange = (enabled: boolean) => {
    setGravityEnabled(enabled);
    gravityRef.current = enabled;
    const message: LabClientMessage = { type: "setGravity", enabled };
    workerRef.current?.postMessage(message);
  };
  const handleReset = () => {
    const message: LabClientMessage = { type: "reset" };
    workerRef.current?.postMessage(message);
  };

  const shoulderJoint = telemetry?.joints[LAB_ARM.joints.shoulder];
  const elbowJoint = telemetry?.joints[LAB_ARM.joints.elbow];

  return (
    <main
      className={styles.page}
      data-lab-status={status}
      data-sim-time={telemetry?.simTimeSec.toFixed(3) ?? ""}
      data-shoulder-angle={shoulderJoint?.angleDeg.toFixed(2) ?? ""}
      data-elbow-angle={elbowJoint?.angleDeg.toFixed(2) ?? ""}
      data-contacts={telemetry?.contacts ?? ""}
    >
      <header className={styles.header}>
        <div>
          <span className={styles.eyebrow}>Phase 1 spike · dev only</span>
          <h1>MuJoCo browser proof</h1>
        </div>
        <span className={`${styles.statusPill} ${styles[`status_${status}`]}`} data-lab-status-pill>
          {status === "loading" ? "Loading MuJoCo WASM…" : status === "ready" ? "Physics running" : "Startup failed"}
        </span>
      </header>

      <section className={styles.workspace}>
        <div className={styles.stageWrap}>
          <div ref={stageRef} className={styles.stage} />
          {status === "loading" && (
            <div className={styles.overlay} role="status">
              <strong>Compiling MuJoCo WebAssembly…</strong>
              <span>First load fetches the physics engine, then runs in a Web Worker.</span>
            </div>
          )}
          {status === "error" && (
            <div className={`${styles.overlay} ${styles.overlayError}`} role="alert">
              <strong>MuJoCo lab failed to start</strong>
              <span>{errorMessage ?? "Unknown error"}</span>
            </div>
          )}
          <div className={styles.stageHint}>Drag to orbit · Scroll to zoom · Right-drag to pan</div>
        </div>

        <aside className={styles.panel}>
          <section className={styles.section}>
            <h2>Manual servo targets</h2>
            <label className={styles.sliderRow}>
              <span>
                Shoulder target <output>{shoulderTarget}°</output>
              </span>
              <input
                type="range"
                min={-LAB_ARM.jointLimitDeg}
                max={LAB_ARM.jointLimitDeg}
                step={1}
                value={shoulderTarget}
                onChange={(event) => handleShoulderChange(Number(event.target.value))}
                aria-label="Shoulder target angle"
              />
            </label>
            <label className={styles.sliderRow}>
              <span>
                Elbow target <output>{elbowTarget}°</output>
              </span>
              <input
                type="range"
                min={-LAB_ARM.jointLimitDeg}
                max={LAB_ARM.jointLimitDeg}
                step={1}
                value={elbowTarget}
                onChange={(event) => handleElbowChange(Number(event.target.value))}
                aria-label="Elbow target angle"
              />
            </label>
            <label className={styles.sliderRow}>
              <span>
                Torque limit <output>{torqueLimit.toFixed(2)} N·m</output>
              </span>
              <input
                type="range"
                min={LAB_ARM.torqueLimit.min}
                max={LAB_ARM.torqueLimit.max}
                step={0.05}
                value={torqueLimit}
                onChange={(event) => handleTorqueChange(Number(event.target.value))}
                aria-label="Servo torque limit"
              />
            </label>
            <div className={styles.actions}>
              <label className={styles.checkboxRow}>
                <input
                  type="checkbox"
                  checked={gravityEnabled}
                  onChange={(event) => handleGravityChange(event.target.checked)}
                />
                Gravity
              </label>
              <button type="button" className={styles.resetButton} onClick={handleReset}>
                Reset pose
              </button>
            </div>
            <p className={styles.note}>
              Set torque to <strong>0 N·m</strong> (or use a very low limit) to see the arm fall or sag under gravity.
            </p>
          </section>

          <section className={styles.section}>
            <h2>Live telemetry</h2>
            <dl className={styles.telemetryGrid}>
              <div>
                <dt>WASM load</dt>
                <dd data-telemetry="load-ms">{formatNumber(readyInfo?.loadMs, 0, " ms")}</dd>
              </div>
              <div>
                <dt>Model compile</dt>
                <dd data-telemetry="compile-ms">{formatNumber(readyInfo?.compileMs, 2, " ms")}</dd>
              </div>
              <div>
                <dt>Simulation time</dt>
                <dd data-telemetry="sim-time">{formatNumber(telemetry?.simTimeSec, 2, " s")}</dd>
              </div>
              <div>
                <dt>Physics steps/s</dt>
                <dd data-telemetry="steps-per-second">{formatNumber(telemetry?.stepsPerSecond, 0)}</dd>
              </div>
              <div>
                <dt>Avg step time</dt>
                <dd data-telemetry="avg-step-ms">{formatNumber(telemetry?.avgStepMs, 3, " ms")}</dd>
              </div>
              <div>
                <dt>Contacts</dt>
                <dd data-telemetry="contacts">{telemetry?.contacts ?? "—"}</dd>
              </div>
              <div>
                <dt>Shoulder angle</dt>
                <dd data-telemetry="shoulder-angle">{formatNumber(shoulderJoint?.angleDeg, 2, "°")}</dd>
              </div>
              <div>
                <dt>Shoulder torque</dt>
                <dd data-telemetry="shoulder-torque">{formatNumber(shoulderJoint?.torqueNm, 2, " N·m")}</dd>
              </div>
              <div>
                <dt>Elbow angle</dt>
                <dd data-telemetry="elbow-angle">{formatNumber(elbowJoint?.angleDeg, 2, "°")}</dd>
              </div>
              <div>
                <dt>Elbow torque</dt>
                <dd data-telemetry="elbow-torque">{formatNumber(elbowJoint?.torqueNm, 2, " N·m")}</dd>
              </div>
            </dl>
            <p className={styles.note}>
              Fixed step {LAB_ARM.timeStepSeconds * 1000} ms · controller kp {LAB_ARM.controller.kp}, kd{" "}
              {LAB_ARM.controller.kd}
            </p>
          </section>

          <p className={styles.footnote}>
            Dev-only Phase 1 proof: official MuJoCo WASM runs in a Web Worker; Three.js only renders the body poses it
            receives. No product UI or project schema is touched.
          </p>
        </aside>
      </section>
    </main>
  );
}

export default MuJoCoLab;
