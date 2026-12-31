"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

import { computeLinkPhysical } from "../lib/robotics/parts.ts";
import type { RobotCompilationMetadata } from "../lib/robotics/compiler.ts";
import { clampNumber, radiansToDegrees } from "../lib/robotics/math.ts";
import {
  ROBOT_BINDING_STATUS_LABELS,
  type RobotJointBinding,
} from "../lib/robotics/bindings.ts";
import type { RoboticsProject, RobotJoint, Vec3 } from "../lib/robotics/schema.ts";
import { resolveServoSpec } from "../lib/robotics/servos.ts";
import {
  ROBOT_STATE_FLOATS_PER_BODY,
  ROBOT_STATE_FLOATS_PER_JOINT,
} from "../lib/robotics/simulation.ts";
import type {
  RobotPhysicsClientMessage,
  RobotPhysicsStateMessage,
  RobotPhysicsWorkerMessage,
} from "./robot-physics-protocol";
import {
  ROBOT_POT_INPUTS_STORAGE_KEY,
  RobotPotInputs,
  type RobotPotInputHandlers,
  type RobotPotentiometerItem,
} from "./robot-pot-inputs";
import {
  createJointHardwareGroup,
  createPartGroup,
  disposeRobotPartCaches,
} from "./robot-parts-three";

export type RobotViewportStatus = "loading" | "ready" | "unavailable" | "error";

const JOINT_PANEL_STORAGE_KEY = "cirkitra.robot-joint-panel-collapsed.v1";
const PHYSICS_PANEL_STORAGE_KEY = "cirkitra.robot-physics-panel-collapsed.v1";
const LINK_PALETTE = ["#60a5fa", "#f59e0b", "#34d399", "#a78bfa", "#f472b6", "#94a3b8", "#38bdf8", "#fb7185"];
const TELEMETRY_INTERVAL_MS = 100;

export interface RobotViewportLifecycle {
  running: boolean;
  playbackSpeed: number;
  resetToken: number;
  onToggleRunning: () => void;
  /** Reset both the circuit simulation and the robot pose. */
  onResetPose: () => void;
}

export interface RobotViewportProps {
  model: RoboticsProject;
  onViewportStatus?: (status: RobotViewportStatus) => void;
  /** Persist edits to link mass / servo torque into the owning project. */
  onModelCommit?: (next: RoboticsProject) => void;
  /** Shared circuit+physics lifecycle. Omit for standalone manual mode (Phase 4 lab). */
  lifecycle?: RobotViewportLifecycle;
  /** Circuit-resolved joint drives (targets + per-joint torque enable). */
  drives?: Record<string, { targetDeg: number; enabled: boolean }>;
  /** Circuit binding statuses used for read-only joint status rows. */
  bindings?: Record<string, RobotJointBinding>;
  /** Potentiometer components rendered in the 3D Inputs overlay. */
  potentiometers?: readonly RobotPotentiometerItem[];
  potHandlers?: RobotPotInputHandlers;
}

interface RobotEngine {
  resetView: () => void;
}

interface RobotViewportDebugApi {
  modelName: string;
  getLinkWorldPoses: () => Record<string, { position: Vec3; quaternion: [number, number, number, number] }>;
}

interface JointTelemetry {
  angleDeg: number;
  targetDeg: number;
  torqueNm: number;
  enabled: boolean;
}

interface RobotTelemetry {
  simTimeSec: number;
  contacts: number;
  stepsPerSecond: number;
  avgStepMs: number;
  running: boolean;
  servoPower: boolean;
  joints: Record<string, JointTelemetry>;
}

function publishRobotViewportDebug(api: RobotViewportDebugApi): void {
  const target = window as unknown as { __cirkitraRobotViewport?: RobotViewportDebugApi };
  target.__cirkitraRobotViewport = api;
}

function clearRobotViewportDebug(api: RobotViewportDebugApi): void {
  const target = window as unknown as { __cirkitraRobotViewport?: RobotViewportDebugApi };
  if (target.__cirkitraRobotViewport === api) delete target.__cirkitraRobotViewport;
}

function normalizeAxis(axis: Vec3): THREE.Vector3 {
  const vector = new THREE.Vector3(axis[0], axis[1], axis[2]);
  if (vector.lengthSq() < 1e-12) vector.set(0, 0, 1);
  else vector.normalize();
  return vector;
}

function buildHomeTargets(model: RoboticsProject): Record<string, number> {
  return Object.fromEntries(model.joints.map((joint) => [joint.id, joint.homeDeg]));
}

function clampTargetsForModel(
  model: RoboticsProject,
  targets: Readonly<Record<string, number>>,
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const joint of model.joints) {
    const requested = targets[joint.id];
    const value = typeof requested === "number" && Number.isFinite(requested) ? requested : joint.homeDeg;
    result[joint.id] = clampNumber(value, joint.limits.minDeg, joint.limits.maxDeg);
  }
  return result;
}

function readStoredCollapse(key: string, fallback: boolean): boolean {
  if (typeof window === "undefined") return fallback;
  try {
    const stored = window.localStorage.getItem(key);
    return stored === null ? fallback : stored === "1";
  } catch {
    return fallback;
  }
}

function persistCollapse(key: string, collapsed: boolean): void {
  try {
    window.localStorage.setItem(key, collapsed ? "1" : "0");
  } catch {
    // storage failures still leave collapse working for this mount
  }
}

function currentMassKg(link: RoboticsProject["links"][number]): number {
  return link.massKg ?? computeLinkPhysical(link).massKg;
}

function currentMaxTorqueNm(joint: RobotJoint): number | null {
  const actuator = joint.actuator;
  if (!actuator) return null;
  return resolveServoSpec(actuator.servoModel ?? "generic", {
    maxTorqueNm: actuator.maxTorqueNm,
    maxSpeedDegPerSec: actuator.maxSpeedDegPerSec,
  }).maxTorqueNm;
}

function formatInputNumber(value: number): string {
  const rounded = Number(value.toPrecision(6));
  return String(rounded);
}

function sameDisplayedNumber(a: number, b: number): boolean {
  return formatInputNumber(a) === formatInputNumber(b);
}

function commitLinkMass(
  model: RoboticsProject,
  linkId: string,
  massKg: number,
  onModelCommit?: (next: RoboticsProject) => void,
): boolean {
  if (!onModelCommit || !Number.isFinite(massKg) || massKg < 0.0001 || massKg > 50) return false;
  const link = model.links.find((candidate) => candidate.id === linkId);
  if (!link) return false;
  if (sameDisplayedNumber(massKg, currentMassKg(link))) return true;
  const next = structuredClone(model);
  const nextLink = next.links.find((candidate) => candidate.id === linkId);
  if (!nextLink) return false;
  nextLink.massKg = massKg;
  onModelCommit(next);
  return true;
}

function commitJointTorque(
  model: RoboticsProject,
  jointId: string,
  maxTorqueNm: number,
  onModelCommit?: (next: RoboticsProject) => void,
): boolean {
  if (!onModelCommit || !Number.isFinite(maxTorqueNm) || maxTorqueNm < 0.0001 || maxTorqueNm > 100) return false;
  const joint = model.joints.find((candidate) => candidate.id === jointId);
  const currentTorque = joint ? currentMaxTorqueNm(joint) : null;
  if (currentTorque === null) return false;
  if (sameDisplayedNumber(maxTorqueNm, currentTorque)) return true;
  const next = structuredClone(model);
  const nextJoint = next.joints.find((candidate) => candidate.id === jointId);
  if (!nextJoint?.actuator) return false;
  nextJoint.actuator.maxTorqueNm = maxTorqueNm;
  onModelCommit(next);
  return true;
}

export function RobotViewport({
  model,
  onViewportStatus,
  onModelCommit,
  lifecycle,
  drives,
  bindings,
  potentiometers,
  potHandlers,
}: RobotViewportProps) {
  const controlled = lifecycle !== undefined;
  const stageRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<RobotEngine | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const metadataRef = useRef<RobotCompilationMetadata | null>(null);
  const latestStateRef = useRef<RobotPhysicsStateMessage | null>(null);
  const lastTelemetryAtRef = useRef(0);
  const lastTelemetryFlagsRef = useRef<{ running: boolean; servoPower: boolean } | null>(null);
  const onStatusRef = useRef(onViewportStatus);
  const targetsRef = useRef<Record<string, number>>(buildHomeTargets(model));
  const runningRef = useRef(true);
  const servoPowerRef = useRef(true);
  const lifecycleRef = useRef(lifecycle);
  const drivesRef = useRef(drives);
  const lastSyncRef = useRef<{
    running?: boolean;
    playbackSpeed?: number;
    drives?: string;
    resetToken?: number;
  }>({});

  const [status, setStatus] = useState<RobotViewportStatus>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [jointsCollapsed, setJointsCollapsed] = useState<boolean>(() =>
    readStoredCollapse(JOINT_PANEL_STORAGE_KEY, true),
  );
  const [physicsCollapsed, setPhysicsCollapsed] = useState<boolean>(() =>
    readStoredCollapse(PHYSICS_PANEL_STORAGE_KEY, false),
  );
  const [inputsCollapsed, setInputsCollapsed] = useState<boolean>(() =>
    readStoredCollapse(JOINT_PANEL_STORAGE_KEY, true)
      ? readStoredCollapse(ROBOT_POT_INPUTS_STORAGE_KEY, false)
      : true,
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [running, setRunning] = useState(true);
  const [servoPower, setServoPower] = useState(true);
  const [targets, setTargets] = useState<Record<string, number>>(() => buildHomeTargets(model));
  const [telemetry, setTelemetry] = useState<RobotTelemetry | null>(null);

  const effectiveRunning = lifecycle ? lifecycle.running : running;
  const drivesSignature = drives
    ? Object.keys(drives)
      .sort()
      .map((jointId) => `${jointId}:${drives[jointId].enabled ? 1 : 0}:${drives[jointId].targetDeg.toFixed(3)}`)
      .join("|")
    : "";

  useEffect(() => {
    onStatusRef.current = onViewportStatus;
  }, [onViewportStatus]);

  useEffect(() => {
    lifecycleRef.current = lifecycle;
    drivesRef.current = drives;
  });

  const toggleJointsCollapsed = () => {
    const next = !jointsCollapsed;
    setJointsCollapsed(next);
    persistCollapse(JOINT_PANEL_STORAGE_KEY, next);
    if (!next) {
      setInputsCollapsed(true);
      persistCollapse(ROBOT_POT_INPUTS_STORAGE_KEY, true);
    }
  };

  const toggleInputsCollapsed = () => {
    const next = !inputsCollapsed;
    setInputsCollapsed(next);
    persistCollapse(ROBOT_POT_INPUTS_STORAGE_KEY, next);
    if (!next) {
      setJointsCollapsed(true);
      persistCollapse(JOINT_PANEL_STORAGE_KEY, true);
    }
  };

  const togglePhysicsCollapsed = () => {
    setPhysicsCollapsed((previous) => {
      const next = !previous;
      persistCollapse(PHYSICS_PANEL_STORAGE_KEY, next);
      return next;
    });
  };

  const handleTargetChange = (jointId: string, value: number) => {
    const next = { ...targetsRef.current, [jointId]: value };
    targetsRef.current = next;
    setTargets(next);
    const command: RobotPhysicsClientMessage = { type: "setTargets", targets: next };
    workerRef.current?.postMessage(command);
  };

  const handleToggleRunning = () => {
    if (lifecycle) {
      lifecycle.onToggleRunning();
      return;
    }
    const next = !runningRef.current;
    runningRef.current = next;
    setRunning(next);
    const command: RobotPhysicsClientMessage = { type: "setRunning", running: next };
    workerRef.current?.postMessage(command);
  };

  const handleServoPowerChange = (enabled: boolean) => {
    servoPowerRef.current = enabled;
    setServoPower(enabled);
    const command: RobotPhysicsClientMessage = { type: "setServoPower", enabled };
    workerRef.current?.postMessage(command);
  };

  const handleReset = () => {
    if (lifecycle) {
      lifecycle.onResetPose();
      return;
    }
    const home = buildHomeTargets(model);
    targetsRef.current = home;
    setTargets(home);
    const targetCommand: RobotPhysicsClientMessage = { type: "setTargets", targets: home };
    const resetCommand: RobotPhysicsClientMessage = { type: "reset" };
    workerRef.current?.postMessage(targetCommand);
    workerRef.current?.postMessage(resetCommand);
  };

  // Push shared circuit lifecycle changes into the live physics worker.
  useEffect(() => {
    if (!lifecycle || status !== "ready") return;
    const worker = workerRef.current;
    if (!worker) return;
    const sync = lastSyncRef.current;
    if (sync.running !== lifecycle.running) {
      const command: RobotPhysicsClientMessage = { type: "setRunning", running: lifecycle.running };
      worker.postMessage(command);
      sync.running = lifecycle.running;
    }
    if (sync.playbackSpeed !== lifecycle.playbackSpeed) {
      const command: RobotPhysicsClientMessage = { type: "setPlaybackSpeed", speed: lifecycle.playbackSpeed };
      worker.postMessage(command);
      sync.playbackSpeed = lifecycle.playbackSpeed;
    }
    if (drives && sync.drives !== drivesSignature) {
      const command: RobotPhysicsClientMessage = { type: "setJointDrives", drives };
      worker.postMessage(command);
      sync.drives = drivesSignature;
    }
    if (sync.resetToken !== lifecycle.resetToken) {
      const reset: RobotPhysicsClientMessage = { type: "reset" };
      worker.postMessage(reset);
      sync.resetToken = lifecycle.resetToken;
      if (drives) {
        // Reset returns targets to home; re-apply the current circuit commands
        // so a subsequent run resumes from the right drive targets.
        const command: RobotPhysicsClientMessage = { type: "setJointDrives", drives };
        worker.postMessage(command);
        sync.drives = drivesSignature;
      }
    }
  }, [lifecycle, drives, drivesSignature, status]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let disposed = false;

    const homeTargets = buildHomeTargets(model);
    targetsRef.current = homeTargets;
    lastSyncRef.current = { resetToken: lifecycleRef.current?.resetToken };

    const report = (next: RobotViewportStatus, message?: string | null) => {
      if (disposed) return;
      setStatus(next);
      if (message !== undefined) setErrorMessage(message);
      onStatusRef.current?.(next);
    };

    // A new model object recompiles physics: show loading and clear the old
    // robot's telemetry/targets until the fresh worker publishes state.
    queueMicrotask(() => {
      if (disposed) return;
      setStatus("loading");
      setErrorMessage(null);
      setTelemetry(null);
      setTargets(homeTargets);
    });

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    } catch {
      queueMicrotask(() => report("unavailable"));
      return;
    }

    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.04;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    const coarsePointer = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, coarsePointer ? 1.6 : 2));
    renderer.setSize(Math.max(stage.clientWidth, 1), Math.max(stage.clientHeight, 1), false);
    renderer.domElement.className = "robot-canvas";
    renderer.domElement.setAttribute("aria-label", `3D robot physics viewport: ${model.name}`);
    renderer.domElement.setAttribute("role", "img");
    stage.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.environment = (() => {
      const pmrem = new THREE.PMREMGenerator(renderer);
      const roomEnvironment = new RoomEnvironment();
      const texture = pmrem.fromScene(roomEnvironment, 0.04).texture;
      scene.environmentIntensity = 0.68;
      roomEnvironment.dispose();
      pmrem.dispose();
      return texture;
    })();
    const environmentTexture = scene.environment as THREE.Texture;

    const camera = new THREE.PerspectiveCamera(34, 1, 0.01, 100);
    camera.up.set(0, 0, 1);
    camera.position.set(0.55, -0.8, 0.55);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.075;
    controls.screenSpacePanning = true;
    controls.minPolarAngle = 0.12;
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.target.set(0, 0, 0.15);
    controls.update();

    const robotRoot = new THREE.Group();
    robotRoot.name = "robot-root";
    robotRoot.visible = false;
    scene.add(robotRoot);

    // Flat link groups are driven directly by MuJoCo world body poses.
    const linkGroups = new Map<string, THREE.Group>();
    for (const link of model.links) {
      const group = new THREE.Group();
      group.name = `link-${link.id}`;
      for (const part of link.parts) group.add(createPartGroup(part));
      robotRoot.add(group);
      linkGroups.set(link.id, group);
    }
    const linkById = new Map(model.links.map((link) => [link.id, link]));
    for (const joint of model.joints) {
      const parentGroup = linkGroups.get(joint.parentLinkId);
      if (!parentGroup) continue;
      const axis = normalizeAxis(joint.axis);
      const vertical = Math.abs(axis.z) > 0.9;
      const hasAuthoredDisc = [joint.parentLinkId, joint.childLinkId].some((linkId) =>
        linkById.get(linkId)?.parts.some((part) => part.kind === "disc"),
      );
      if (vertical && hasAuthoredDisc) continue;
      const hardware = createJointHardwareGroup(joint.axis, vertical ? "slewing" : "clevis");
      hardware.position.set(joint.origin[0], joint.origin[1], joint.origin[2]);
      parentGroup.add(hardware);
    }

    const disposables: Array<{ dispose: () => void }> = [];
    let stageBuilt = false;
    let frameCamera = () => {};

    const buildStage = (bounds: THREE.Box3) => {
      const sphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0.15), 0.3);
      bounds.getBoundingSphere(sphere);
      sphere.radius = Math.max(sphere.radius, 0.08);
      const center = sphere.center;
      const floorZ = 0;
      const deckRadius = Math.max(sphere.radius * 1.85, 0.34);

      const deckGeometry = new THREE.CircleGeometry(deckRadius, 96);
      const deckMaterial = new THREE.MeshStandardMaterial({ color: 0x0c1620, roughness: 0.92, metalness: 0.08 });
      const deck = new THREE.Mesh(deckGeometry, deckMaterial);
      deck.position.set(center.x, center.y, floorZ - 0.0015);
      deck.receiveShadow = true;
      scene.add(deck);
      disposables.push(deckGeometry, deckMaterial);

      const rimGeometry = new THREE.TorusGeometry(deckRadius, Math.max(0.0016, deckRadius * 0.004), 8, 96);
      const rimMaterial = new THREE.MeshStandardMaterial({ color: 0x26394c, roughness: 0.55, metalness: 0.45 });
      const rim = new THREE.Mesh(rimGeometry, rimMaterial);
      rim.position.set(center.x, center.y, floorZ + 0.0005);
      scene.add(rim);
      disposables.push(rimGeometry, rimMaterial);

      const grid = new THREE.GridHelper(deckRadius * 2, 20, 0x2b4057, 0x192a3a);
      grid.rotation.x = Math.PI / 2;
      grid.position.set(center.x, center.y, floorZ + 0.0008);
      const gridMaterial = grid.material as THREE.Material;
      gridMaterial.transparent = true;
      gridMaterial.opacity = 0.34;
      gridMaterial.depthWrite = false;
      scene.add(grid);
      disposables.push(grid.geometry, gridMaterial);

      scene.add(new THREE.HemisphereLight(0xbfd8ff, 0x1a2230, 0.32));
      const key = new THREE.DirectionalLight(0xfff4e6, 2.35);
      key.position.set(center.x + 1.1, center.y - 1.55, Math.max(1.4, center.z + 1.8));
      key.target.position.set(center.x, center.y, Math.max(0.08, center.z * 0.85));
      key.castShadow = true;
      const shadowSize = coarsePointer ? 1024 : 2048;
      key.shadow.mapSize.set(shadowSize, shadowSize);
      const shadowExtent = Math.max(0.5, sphere.radius * 2.1);
      key.shadow.camera.left = -shadowExtent;
      key.shadow.camera.right = shadowExtent;
      key.shadow.camera.top = shadowExtent;
      key.shadow.camera.bottom = -shadowExtent;
      key.shadow.camera.near = 0.1;
      key.shadow.camera.far = Math.max(6, key.position.distanceTo(key.target.position) + shadowExtent * 2.5);
      key.shadow.bias = -0.0004;
      key.shadow.normalBias = 0.012;
      key.shadow.radius = 2.2;
      scene.add(key, key.target);
      disposables.push(key.shadow);

      const fill = new THREE.DirectionalLight(0x9fc6ff, 0.85);
      fill.position.set(center.x - 1.9, center.y - 0.7, 1.5);
      scene.add(fill);
      const rimLight = new THREE.DirectionalLight(0x7dd3fc, 1.35);
      rimLight.position.set(center.x - 1.4, center.y + 1.8, 1.9);
      scene.add(rimLight);

      frameCamera = () => {
        const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
        const distance = (sphere.radius / Math.sin(halfFov)) * 1.14;
        const direction = new THREE.Vector3(1.1, -1.35, 0.72).normalize();
        camera.position.copy(center).addScaledVector(direction, distance);
        camera.near = Math.max(0.005, distance / 100);
        camera.far = distance * 30;
        camera.updateProjectionMatrix();
        controls.target.copy(center);
        controls.minDistance = Math.max(0.12, sphere.radius * 0.45);
        controls.maxDistance = Math.max(3, sphere.radius * 16);
        controls.update();
      };
      frameCamera();
    };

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

    const parseTelemetry = (
      message: RobotPhysicsStateMessage,
      metadata: RobotCompilationMetadata,
    ): RobotTelemetry => {
      const joints: Record<string, JointTelemetry> = {};
      for (let index = 0; index < metadata.joints.length; index += 1) {
        const joint = metadata.joints[index];
        const offset = index * ROBOT_STATE_FLOATS_PER_JOINT;
        joints[joint.jointId] = {
          angleDeg: radiansToDegrees(message.jointStateBuffer[offset]),
          targetDeg: radiansToDegrees(message.jointStateBuffer[offset + 1]),
          torqueNm: message.jointStateBuffer[offset + 2],
          enabled: message.jointStateBuffer[offset + 3] === 1,
        };
      }
      return {
        simTimeSec: message.simTimeSec,
        contacts: message.contacts,
        stepsPerSecond: message.stepsPerSecond,
        avgStepMs: message.avgStepMs,
        running: message.running,
        servoPower: message.servoPower,
        joints,
      };
    };

    const applyBodyPoses = (
      message: RobotPhysicsStateMessage,
      metadata: RobotCompilationMetadata,
    ) => {
      const buffer = message.bodyPoseBuffer;
      for (let index = 0; index < metadata.bodies.length; index += 1) {
        const body = metadata.bodies[index];
        const group = linkGroups.get(body.linkId);
        if (!group) continue;
        const offset = index * ROBOT_STATE_FLOATS_PER_BODY;
        group.position.set(buffer[offset], buffer[offset + 1], buffer[offset + 2]);
        group.quaternion.set(buffer[offset + 4], buffer[offset + 5], buffer[offset + 6], buffer[offset + 3]);
      }
    };

    const worker = new Worker(new URL("./robot-physics.worker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;
    metadataRef.current = null;
    latestStateRef.current = null;
    lastTelemetryAtRef.current = 0;
    lastTelemetryFlagsRef.current = null;

    worker.onmessage = (event: MessageEvent<RobotPhysicsWorkerMessage>) => {
      if (disposed) return;
      const message = event.data;
      if (message.type === "error") {
        report("error", message.message);
        return;
      }
      if (message.type === "ready") {
        metadataRef.current = message.metadata;
        return;
      }
      const metadata = metadataRef.current;
      if (!metadata) return;
      latestStateRef.current = message;
      applyBodyPoses(message, metadata);
      if (!stageBuilt) {
        robotRoot.visible = true;
        robotRoot.updateMatrixWorld(true);
        const bounds = new THREE.Box3().setFromObject(robotRoot);
        buildStage(bounds);
        stageBuilt = true;
        report("ready");
      }
      const flags = lastTelemetryFlagsRef.current;
      const flagsChanged = !flags || flags.running !== message.running || flags.servoPower !== message.servoPower;
      const now = performance.now();
      if (message.forceUpdate === true || flagsChanged || now - lastTelemetryAtRef.current >= TELEMETRY_INTERVAL_MS) {
        lastTelemetryAtRef.current = now;
        lastTelemetryFlagsRef.current = { running: message.running, servoPower: message.servoPower };
        setTelemetry(parseTelemetry(message, metadata));
      }
    };
    worker.onerror = (event) => {
      if (disposed) return;
      report("error", event.message || "The MuJoCo physics worker failed to start.");
    };

    const effectiveTargets = clampTargetsForModel(model, homeTargets);
    const lifecycleInit = lifecycleRef.current;
    const initMessage: RobotPhysicsClientMessage = {
      type: "init",
      robot: model,
      running: lifecycleInit ? lifecycleInit.running : runningRef.current,
      servoPower: servoPowerRef.current,
      playbackSpeed: lifecycleInit ? lifecycleInit.playbackSpeed : 1,
      targets: lifecycleInit ? {} : effectiveTargets,
      drives: lifecycleInit ? drivesRef.current : undefined,
    };
    worker.postMessage(initMessage);

    const handleVisibilityChange = () => {
      if (!workerRef.current) return;
      if (document.hidden) {
        const pause: RobotPhysicsClientMessage = { type: "setRunning", running: false };
        workerRef.current.postMessage(pause);
      } else {
        const desiredRunning = lifecycleRef.current
          ? lifecycleRef.current.running
          : runningRef.current;
        const resume: RobotPhysicsClientMessage = { type: "setRunning", running: desiredRunning };
        workerRef.current.postMessage(resume);
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    let debugApi: RobotViewportDebugApi | null = null;
    if (process.env.NODE_ENV !== "production") {
      debugApi = {
        modelName: model.name,
        getLinkWorldPoses: () => {
          robotRoot.updateMatrixWorld(true);
          const poses: Record<string, { position: Vec3; quaternion: [number, number, number, number] }> = {};
          for (const [linkId, group] of linkGroups) {
            const position = new THREE.Vector3();
            const quaternion = new THREE.Quaternion();
            group.getWorldPosition(position);
            group.getWorldQuaternion(quaternion);
            poses[linkId] = {
              position: [position.x, position.y, position.z],
              quaternion: [quaternion.w, quaternion.x, quaternion.y, quaternion.z],
            };
          }
          return poses;
        },
      };
      publishRobotViewportDebug(debugApi);
    }

    let animationFrame = 0;
    const render = () => {
      controls.update();
      renderer.render(scene, camera);
      animationFrame = requestAnimationFrame(render);
    };
    animationFrame = requestAnimationFrame(render);

    engineRef.current = { resetView: () => frameCamera() };

    return () => {
      disposed = true;
      cancelAnimationFrame(animationFrame);
      resizeObserver.disconnect();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      controls.dispose();
      worker.onmessage = null;
      worker.onerror = null;
      try {
        const shutdown: RobotPhysicsClientMessage = { type: "shutdown" };
        worker.postMessage(shutdown);
      } catch {
        // worker may already be gone
      }
      worker.terminate();
      if (workerRef.current === worker) workerRef.current = null;
      metadataRef.current = null;
      latestStateRef.current = null;
      if (debugApi) clearRobotViewportDebug(debugApi);
      for (const item of disposables) item.dispose();
      environmentTexture.dispose();
      disposeRobotPartCaches();
      renderer.dispose();
      if (renderer.domElement.parentElement === stage) stage.removeChild(renderer.domElement);
      engineRef.current = null;
    };
  }, [model]);

  const actuatedJoints: RobotJoint[] = model.joints.filter((joint) => Boolean(joint.actuator));
  const liveJointTelemetry = telemetry?.joints;

  return (
    <div
      className={`robot-viewport robot-viewport-${status}`}
      data-robot-links={model.links.length}
      data-robot-joints={model.joints.length}
      data-viewport-status={status}
      data-robot-model={model.name}
      data-robot-control-mode={controlled ? "circuit" : "manual"}
      data-playback-speed={String(lifecycle ? lifecycle.playbackSpeed : 1)}
      data-physics-running={telemetry ? String(telemetry.running) : ""}
      data-servo-power={telemetry ? String(telemetry.servoPower) : ""}
      data-sim-time={telemetry ? telemetry.simTimeSec.toFixed(3) : ""}
      data-contacts={telemetry ? String(telemetry.contacts) : ""}
      data-steps-per-second={telemetry ? telemetry.stepsPerSecond.toFixed(0) : ""}
    >
      <div ref={stageRef} className="robot-stage" />
      {status === "ready" && (
        <>
          <div className="robot-overlay-top">
            <div className="robot-caption">
              <strong>{model.name}</strong>
              <span>
                {controlled
                  ? "Live MuJoCo physics — circuit-driven joints"
                  : "Live MuJoCo physics — manual servo targets"}
              </span>
            </div>
            <button
              type="button"
              className="robot-reset-view"
              onClick={() => engineRef.current?.resetView()}
            >
              Reset view
            </button>
          </div>

          <div
            className={`robot-physics-panel${physicsCollapsed ? " is-collapsed" : ""}`}
            aria-label="Physics controls"
            data-physics-collapsed={physicsCollapsed ? "true" : "false"}
          >
            <button
              type="button"
              className="robot-joint-head robot-physics-head"
              onClick={togglePhysicsCollapsed}
              aria-expanded={!physicsCollapsed}
              aria-controls="robot-physics-controls"
              title={physicsCollapsed ? "Show physics controls" : "Minimize physics controls"}
            >
              <strong>Physics</strong>
              <span className="robot-joint-summary">
                {physicsCollapsed
                  ? `${effectiveRunning ? "Running" : "Paused"} · ${servoPower ? "Servos on" : "Servos off"}`
                  : `${effectiveRunning ? "Running" : "Paused"}${servoPower ? "" : " · Off"}`}
              </span>
              <span className="robot-joint-toggle" aria-hidden="true">{physicsCollapsed ? "+" : "−"}</span>
            </button>
            {!physicsCollapsed && (
              <div id="robot-physics-controls" className="robot-physics-body">
                <div className="robot-physics-actions">
                  <button type="button" className="robot-action-button primary" onClick={handleToggleRunning}>
                    {effectiveRunning ? "Pause" : "Play"}
                  </button>
                  <button type="button" className="robot-action-button" onClick={handleReset}>
                    Reset pose
                  </button>
                  <label className="robot-power-toggle" title="Toggle servo torque">
                    <input
                      type="checkbox"
                      checked={servoPower}
                      onChange={(event) => handleServoPowerChange(event.target.checked)}
                    />
                    Servos
                  </label>
                </div>

                {lifecycle ? (
                  <div className="robot-drive-list" aria-label="Joint drive status">
                    {actuatedJoints.length === 0 ? (
                      <p className="robot-physics-empty">No actuated joints in this robot model.</p>
                    ) : (
                      actuatedJoints.map((joint) => {
                        const binding = bindings?.[joint.id];
                        const bindingStatus = binding?.status ?? "unbound";
                        return (
                          <div
                            key={joint.id}
                            className="robot-drive-row"
                            data-drive-joint={joint.id}
                            data-binding-status={bindingStatus}
                          >
                            <span>{joint.name}</span>
                            <small className={`robot-drive-status ${bindingStatus}`}>
                              {ROBOT_BINDING_STATUS_LABELS[bindingStatus]}
                            </small>
                          </div>
                        );
                      })
                    )}
                  </div>
                ) : (
                  <div className="robot-target-list">
                    {actuatedJoints.length === 0 ? (
                      <p className="robot-physics-empty">No actuated joints in this robot model.</p>
                    ) : (
                      actuatedJoints.map((joint) => {
                        const value = clampNumber(
                          targets[joint.id] ?? joint.homeDeg,
                          joint.limits.minDeg,
                          joint.limits.maxDeg,
                        );
                        return (
                          <label key={joint.id} className="robot-target-row">
                            <span>
                              <span>{joint.name}</span>
                              <output>{value.toFixed(0)}°</output>
                            </span>
                            <input
                              type="range"
                              min={joint.limits.minDeg}
                              max={joint.limits.maxDeg}
                              step={1}
                              value={value}
                              onChange={(event) => handleTargetChange(joint.id, Number(event.target.value))}
                              aria-label={`${joint.name} target angle`}
                            />
                          </label>
                        );
                      })
                    )}
                  </div>
                )}

                <button
                  type="button"
                  className="robot-settings-toggle"
                  onClick={() => setSettingsOpen((open) => !open)}
                  aria-expanded={settingsOpen}
                >
                  {settingsOpen ? "Hide model settings" : "Model settings"}
                </button>
                {settingsOpen && (
                  <div className="robot-settings">
                    <p className="robot-settings-heading">Link mass (kg)</p>
                    {model.links.map((link) => {
                      const mass = currentMassKg(link);
                      return (
                        <label key={link.id} className="robot-setting-row">
                          <span>{link.name}</span>
                          <input
                            key={`${link.id}-${mass}`}
                            type="number"
                            min={0.0001}
                            max={50}
                            step="any"
                            defaultValue={formatInputNumber(mass)}
                            disabled={!onModelCommit}
                            aria-label={`${link.name} mass in kilograms`}
                            onBlur={(event) => {
                              const value = Number(event.currentTarget.value);
                              if (!commitLinkMass(model, link.id, value, onModelCommit)) {
                                event.currentTarget.value = formatInputNumber(mass);
                              }
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") event.currentTarget.blur();
                            }}
                          />
                        </label>
                      );
                    })}
                    <p className="robot-settings-heading">Servo max torque (N·m)</p>
                    {actuatedJoints.map((joint) => {
                      const maxTorque = currentMaxTorqueNm(joint) ?? 0;
                      return (
                        <label key={joint.id} className="robot-setting-row">
                          <span>{joint.name}</span>
                          <input
                            key={`${joint.id}-${maxTorque}`}
                            type="number"
                            min={0.0001}
                            max={100}
                            step="any"
                            defaultValue={formatInputNumber(maxTorque)}
                            disabled={!onModelCommit}
                            aria-label={`${joint.name} max torque in newton meters`}
                            onBlur={(event) => {
                              const value = Number(event.currentTarget.value);
                              if (!commitJointTorque(model, joint.id, value, onModelCommit)) {
                                event.currentTarget.value = formatInputNumber(maxTorque);
                              }
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") event.currentTarget.blur();
                            }}
                          />
                        </label>
                      );
                    })}
                    <p className="robot-settings-note">
                      Changes save as one Undo step, recompile the model, and reset the pose.
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>

          {lifecycle && potentiometers && potHandlers && (
            <RobotPotInputs
              pots={potentiometers}
              handlers={potHandlers}
              collapsed={inputsCollapsed}
              onToggle={toggleInputsCollapsed}
            />
          )}

          <div className="robot-bottom-overlay">
            <div className="robot-hint">Drag to orbit · Scroll to zoom · Right-drag to pan</div>
            <div
              className={`robot-joint-panel${jointsCollapsed ? " is-collapsed" : ""}`}
              aria-label="Robot joints"
              data-joints-collapsed={jointsCollapsed ? "true" : "false"}
            >
              <button
                type="button"
                className="robot-joint-head"
                onClick={toggleJointsCollapsed}
                aria-expanded={!jointsCollapsed}
                aria-controls="robot-joint-list"
                title={jointsCollapsed ? "Show joints" : "Minimize joints"}
              >
                <strong>Joints</strong>
                <span className="robot-joint-summary">
                  {model.links.length} links · {model.joints.length} joints
                </span>
                <span className="robot-joint-toggle" aria-hidden="true">
                  {jointsCollapsed ? "+" : "−"}
                </span>
              </button>
              {!jointsCollapsed && (
                <ul id="robot-joint-list">
                  {model.joints.map((joint) => {
                    const childIndex = model.links.findIndex((link) => link.id === joint.childLinkId);
                    const dotColor = LINK_PALETTE[(childIndex >= 0 ? childIndex : 0) % LINK_PALETTE.length];
                    const live = liveJointTelemetry?.[joint.id];
                    const binding = lifecycle ? bindings?.[joint.id] : undefined;
                    const bindingStatus = binding?.status ?? (lifecycle && joint.actuator ? "unbound" : null);
                    const angle = live ? live.angleDeg : joint.homeDeg;
                    const target = clampNumber(
                      lifecycle ? binding?.targetDeg ?? joint.homeDeg : targets[joint.id] ?? joint.homeDeg,
                      joint.limits.minDeg,
                      joint.limits.maxDeg,
                    );
                    const statusText = !joint.actuator
                      ? "Passive joint"
                      : bindingStatus
                        ? bindingStatus === "active"
                          ? servoPower
                            ? `Active · ${(live?.torqueNm ?? 0).toFixed(2)} N·m`
                            : "Servo power off"
                          : ROBOT_BINDING_STATUS_LABELS[bindingStatus]
                        : servoPower
                          ? `→ ${target.toFixed(0)}° · ${(live?.torqueNm ?? 0).toFixed(2)} N·m`
                          : "Servo power off";
                    return (
                      <li
                        key={joint.id}
                        data-joint-id={joint.id}
                        data-joint-angle={angle.toFixed(2)}
                        data-joint-target={target.toFixed(1)}
                        data-joint-torque={live ? live.torqueNm.toFixed(3) : ""}
                        data-binding-status={bindingStatus ?? ""}
                      >
                        <span className="robot-joint-dot" style={{ background: dotColor }} aria-hidden="true" />
                        <span className="robot-joint-name" title={joint.name}>{joint.name}</span>
                        <output className="robot-joint-angle">{angle.toFixed(1)}°</output>
                        <small className="robot-joint-status">{statusText}</small>
                      </li>
                    );
                  })}
                </ul>
              )}
              {!jointsCollapsed && model.joints.length === 0 && (
                <p className="robot-joint-empty">Static model — no articulated joints.</p>
              )}
            </div>
          </div>
        </>
      )}
      {status !== "ready" && (
        <div className="robot-fallback" role="status">
          {status === "loading"
            ? "Starting MuJoCo physics…"
            : status === "unavailable"
              ? "3D view is unavailable in this browser."
              : errorMessage ?? "The 3D physics view could not be started."}
        </div>
      )}
    </div>
  );
}

export default RobotViewport;
