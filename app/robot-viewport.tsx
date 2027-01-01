"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

import type { RobotCompilationMetadata } from "../lib/robotics/compiler.ts";
import {
  createRobotElectricalTrackerState,
  evaluateRobotElectrical,
  type RobotElectricalReading,
  type RobotElectricalResult,
  type RobotElectricalSupply,
  type RobotElectricalWarning,
} from "../lib/robotics/electrical.ts";
import { clampNumber, mat3FromEulerDeg, quatFromMat3, radiansToDegrees } from "../lib/robotics/math.ts";
import {
  ROBOT_BINDING_STATUS_LABELS,
  type RobotJointBinding,
} from "../lib/robotics/bindings.ts";
import { gripperActuatorKey, jointHomeValue, jointLimits, type RoboticsProject, type RobotJoint, type RobotProp, type Vec3 } from "../lib/robotics/schema.ts";
import { RobotInspector, type RobotSensorComponentOption } from "./robot-inspector";
import type { RoboticsScene } from "../lib/robotics/scene.ts";
import {
  ROBOT_STATE_FLOATS_PER_BODY,
  ROBOT_STATE_FLOATS_PER_GRIPPER,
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
const FEEDBACK_INTERVAL_MS = 50;
const CHART_SAMPLE_INTERVAL_MS = 90;
const CHART_MAX_POINTS = 72;

export interface RobotViewportLifecycle {
  running: boolean;
  playbackSpeed: number;
  resetToken: number;
  onToggleRunning: () => void;
  /** Reset both the circuit simulation and the robot pose. */
  onResetPose: () => void;
}

export interface RobotViewportDrive {
  targetDeg: number;
  targetVelocityDegPerSec?: number;
  enabled: boolean;
  torqueScale?: number;
  speedScale?: number;
}

export interface RobotViewportElectrical {
  readings: Readonly<Record<string, RobotElectricalReading>>;
  warnings: readonly RobotElectricalWarning[];
  totalCurrentA: number;
  minSupplyVoltageV: number | null;
}

export interface RobotViewportGripperDrive {
  /** 0 = jaws closed, 1 = jaws fully open. */
  openFraction: number;
  enabled?: boolean;
  torqueScale?: number;
  speedScale?: number;
}

export interface RobotViewportProps {
  model: RoboticsProject;
  onViewportStatus?: (status: RobotViewportStatus) => void;
  /** Persist edits to link mass / servo torque into the owning project. */
  onModelCommit?: (next: RoboticsProject) => void;
  /** Shared circuit+physics lifecycle. Omit for standalone manual mode (Phase 4 lab). */
  lifecycle?: RobotViewportLifecycle;
  /** Circuit-resolved joint drives (targets, torque enable, voltage scaling). */
  drives?: Record<string, RobotViewportDrive>;
  /** Circuit binding statuses used for read-only joint status rows. */
  bindings?: Record<string, RobotJointBinding>;
  /** Circuit-resolved jaw openings for actuated gripper parts. */
  grippers?: Record<string, RobotViewportGripperDrive>;
  /** Latest Studio electrical summary (scales + warnings). Live readings render inside the viewport. */
  electrical?: RobotViewportElectrical | null;
  /** Per-joint circuit supply state used for live viewport electrical evaluation. */
  supplies?: Readonly<Record<string, RobotElectricalSupply>> | null;
  /** Raw physics telemetry callback for circuit/electrical feedback (throttled ~20 Hz). */
  onTelemetry?: (telemetry: RobotViewportTelemetry) => void;
  /** Angle-sensor components available for joint feedback bindings. */
  sensorComponents?: readonly RobotSensorComponentOption[];
  /** Optional owning project scene used by the Inspector for combined export. */
  scene?: RoboticsScene | null;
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
  getPropWorldPoses: () => Record<string, { position: Vec3; quaternion: [number, number, number, number] }>;
  getGripperOpenFractions: () => Record<string, number>;
  getGripperStates: () => Record<string, { openFraction: number; targetFraction: number; jawForceN: number; enabled: boolean }>;
}

interface JointTelemetry {
  angleDeg: number;
  targetDeg: number;
  torqueNm: number;
  enabled: boolean;
  angularVelocityRadPerSec: number;
  jointType?: "revolute" | "continuous" | "prismatic";
  positionMeters?: number;
  targetMeters?: number;
  linearVelocityMPerSec?: number;
}

export interface GripperTelemetry {
  openFraction: number;
  targetFraction: number;
  jawForceN: number;
  enabled: boolean;
}

export interface RobotViewportTelemetry {
  simTimeSec: number;
  contacts: number;
  stepsPerSecond: number;
  avgStepMs: number;
  running: boolean;
  servoPower: boolean;
  joints: Record<string, JointTelemetry>;
  grippers: Record<string, GripperTelemetry>;
}

interface ChartPoint {
  t: number;
  angle: number;
  target: number;
  torque: number;
  current: number;
  voltage: number;
}

function publishRobotViewportDebug(api: RobotViewportDebugApi): void {
  const target = window as unknown as { __cirkitraRobotViewport?: RobotViewportDebugApi };
  target.__cirkitraRobotViewport = api;
}

function clearRobotViewportDebug(api: RobotViewportDebugApi): void {
  const target = window as unknown as { __cirkitraRobotViewport?: RobotViewportDebugApi };
  if (target.__cirkitraRobotViewport === api) delete target.__cirkitraRobotViewport;
}

const PROP_COLORS = {
  box: 0xc98a4b,
  cylinder: 0x3f8f9a,
  sphere: 0xd97706,
  fixed: 0x64748b,
} as const;

function createPropGroup(prop: RobotProp): { group: THREE.Group; geometry: THREE.BufferGeometry; material: THREE.Material } {
  const geometry = prop.shape === "box"
    ? new THREE.BoxGeometry(prop.size![0], prop.size![1], prop.size![2])
    : prop.shape === "cylinder"
      ? new THREE.CylinderGeometry(prop.radius!, prop.radius!, prop.height!, 36).rotateX(Math.PI / 2)
      : new THREE.SphereGeometry(prop.radius!, 32, 20);
  const material = new THREE.MeshStandardMaterial({
    color: prop.fixed ? PROP_COLORS.fixed : PROP_COLORS[prop.shape],
    roughness: prop.fixed ? 0.85 : 0.62,
    metalness: 0.04,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const group = new THREE.Group();
  group.name = `prop-${prop.id}`;
  group.add(mesh);
  const rotationDeg = prop.rotationDeg ?? [0, 0, 0];
  const quaternion = quatFromMat3(mat3FromEulerDeg(rotationDeg));
  group.position.set(prop.position[0], prop.position[1], prop.position[2]);
  group.quaternion.set(quaternion[1], quaternion[2], quaternion[3], quaternion[0]);
  return { group, geometry, material };
}

function normalizeAxis(axis: Vec3): THREE.Vector3 {
  const vector = new THREE.Vector3(axis[0], axis[1], axis[2]);
  if (vector.lengthSq() < 1e-12) vector.set(0, 0, 1);
  else vector.normalize();
  return vector;
}

function buildHomeTargets(model: RoboticsProject): Record<string, number> {
  return Object.fromEntries(model.joints.map((joint) => [joint.id, jointHomeValue(joint)]));
}

function defaultChartJointId(model: RoboticsProject): string {
  return model.joints.find((joint) => joint.actuator)?.id ?? model.joints[0]?.id ?? "";
}

function formatDisplay(value: number | undefined, digits = 1): string {
  const numeric = value ?? 0;
  const normalized = Math.abs(numeric) < 0.5 * 10 ** -digits ? 0 : numeric;
  return normalized.toFixed(digits);
}

function clampTargetsForModel(
  model: RoboticsProject,
  targets: Readonly<Record<string, number>>,
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const joint of model.joints) {
    const requested = targets[joint.id];
    const value = typeof requested === "number" && Number.isFinite(requested) ? requested : jointHomeValue(joint);
    const limits = jointLimits(joint);
    result[joint.id] = limits ? clampNumber(value, limits.min, limits.max) : value;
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

export function RobotViewport({
  model,
  onViewportStatus,
  onModelCommit,
  lifecycle,
  drives,
  bindings,
  grippers,
  electrical,
  supplies,
  onTelemetry,
  sensorComponents,
  scene,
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
  const lastFeedbackAtRef = useRef(0);
  const lastTelemetryFlagsRef = useRef<{ running: boolean; servoPower: boolean } | null>(null);
  const onStatusRef = useRef(onViewportStatus);
  const onTelemetryRef = useRef(onTelemetry);
  const targetsRef = useRef<Record<string, number>>(buildHomeTargets(model));
  const runningRef = useRef(true);
  const servoPowerRef = useRef(true);
  const lifecycleRef = useRef(lifecycle);
  const drivesRef = useRef(drives);
  const grippersRef = useRef(grippers);
  const applyGripperVisualsRef = useRef<(() => void) | null>(null);
  const electricalRef = useRef(electrical);
  const suppliesRef = useRef(supplies);
  const uiElectricalTrackerRef = useRef(createRobotElectricalTrackerState());
  const lastChartSampleRef = useRef({ simTime: -Infinity, wall: 0 });
  const lastSyncRef = useRef<{
    running?: boolean;
    playbackSpeed?: number;
    drives?: string;
    grippers?: string;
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
  const [inspectorNotice, setInspectorNotice] = useState<string | null>(null);
  const [running, setRunning] = useState(true);
  const [servoPower, setServoPower] = useState(true);
  const [targets, setTargets] = useState<Record<string, number>>(() => buildHomeTargets(model));
  const [telemetry, setTelemetry] = useState<RobotViewportTelemetry | null>(null);
  const [liveElectrical, setLiveElectrical] = useState<RobotElectricalResult | null>(null);
  const [chartState, setChartState] = useState<{
    model: RoboticsProject;
    jointId: string;
    history: Record<string, ChartPoint[]>;
  }>(() => ({ model, jointId: defaultChartJointId(model), history: {} }));
  const chartJointId = chartState.model === model && model.joints.some((joint) => joint.id === chartState.jointId)
    ? chartState.jointId
    : defaultChartJointId(model);
  const chartHistory = chartState.model === model ? chartState.history : {};

  const effectiveRunning = lifecycle ? lifecycle.running : running;
  const drivesSignature = drives
    ? Object.keys(drives)
      .sort()
      .map((jointId) => {
        const drive = drives[jointId];
        return `${jointId}:${drive.enabled ? 1 : 0}:${drive.targetDeg.toFixed(3)}:${(drive.targetVelocityDegPerSec ?? 0).toFixed(3)}:${(drive.torqueScale ?? 1).toFixed(3)}:${(drive.speedScale ?? 1).toFixed(3)}`;
      })
      .join("|")
    : "";
  const gripperDrivesSignature = grippers
    ? Object.keys(grippers)
      .sort()
      .map((key) => {
        const drive = grippers[key];
        return `${key}:${drive.enabled === false ? 0 : 1}:${drive.openFraction.toFixed(4)}:${(drive.torqueScale ?? 1).toFixed(4)}:${(drive.speedScale ?? 1).toFixed(4)}`;
      })
      .join("|")
    : "";

  useEffect(() => {
    onStatusRef.current = onViewportStatus;
  }, [onViewportStatus]);

  useEffect(() => {
    onTelemetryRef.current = onTelemetry;
  }, [onTelemetry]);

  useEffect(() => {
    suppliesRef.current = supplies;
  }, [supplies]);

  useEffect(() => {
    grippersRef.current = grippers;
    applyGripperVisualsRef.current?.();
  }, [grippers]);

  useEffect(() => {
    lifecycleRef.current = lifecycle;
    drivesRef.current = drives;
    electricalRef.current = liveElectrical ?? electrical;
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

  const toggleInputsCollapsed = useCallback(() => {
    const next = !inputsCollapsed;
    setInputsCollapsed(next);
    persistCollapse(ROBOT_POT_INPUTS_STORAGE_KEY, next);
    if (!next) {
      setJointsCollapsed(true);
      persistCollapse(JOINT_PANEL_STORAGE_KEY, true);
    }
  }, [inputsCollapsed]);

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
    if (grippers && sync.grippers !== gripperDrivesSignature) {
      const command: RobotPhysicsClientMessage = { type: "setGripperDrives", gripperDrives: grippers };
      worker.postMessage(command);
      sync.grippers = gripperDrivesSignature;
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
      if (grippers) {
        const command: RobotPhysicsClientMessage = { type: "setGripperDrives", gripperDrives: grippers };
        worker.postMessage(command);
        sync.grippers = gripperDrivesSignature;
      }
    }
  }, [lifecycle, drives, drivesSignature, grippers, gripperDrivesSignature, status]);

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
      setLiveElectrical(null);
      uiElectricalTrackerRef.current = createRobotElectricalTrackerState();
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

    const disposables: Array<{ dispose: () => void }> = [];
    const robotRoot = new THREE.Group();
    robotRoot.name = "robot-root";
    robotRoot.visible = false;
    scene.add(robotRoot);

    const propRoot = new THREE.Group();
    propRoot.name = "props-root";
    scene.add(propRoot);
    const propVisuals: Array<{ id: string; group: THREE.Group }> = [];
    for (const prop of model.props ?? []) {
      const visual = createPropGroup(prop);
      propRoot.add(visual.group);
      propVisuals.push({ id: prop.id, group: visual.group });
      disposables.push(visual.geometry, visual.material);
    }

    // Flat link groups are driven directly by MuJoCo world body poses.
    const linkGroups = new Map<string, THREE.Group>();
    const physicalGripperFractions = new Map<string, number>();
    const gripperVisuals: Array<{
      key: string;
      left: THREE.Object3D;
      right: THREE.Object3D;
      closedCenterY: number;
      openCenterY: number;
      lastFraction: number;
    }> = [];
    for (const link of model.links) {
      const group = new THREE.Group();
      group.name = `link-${link.id}`;
      link.parts.forEach((part, partIndex) => {
        const partGroup = createPartGroup(part, { meshAssets: model.meshAssets });
        group.add(partGroup);
        if (part.kind === "gripper" && part.actuator) {
          const handles = partGroup.userData.gripperJaws as
            | { left: THREE.Object3D; right: THREE.Object3D; closedCenterY: number; openCenterY: number }
            | undefined;
          if (handles) {
            gripperVisuals.push({
              key: gripperActuatorKey(link.id, partIndex),
              left: handles.left,
              right: handles.right,
              closedCenterY: handles.closedCenterY,
              openCenterY: handles.openCenterY,
              lastFraction: Number.NaN,
            });
          }
        }
      });
      robotRoot.add(group);
      linkGroups.set(link.id, group);
    }
    const setGripperVisualFraction = (key: string, rawFraction: number) => {
      const fraction = clampNumber(rawFraction, 0, 1.25);
      for (const visual of gripperVisuals) {
        if (visual.key !== key) continue;
        if (fraction === visual.lastFraction) continue;
        visual.lastFraction = fraction;
        const centerY = visual.closedCenterY + (visual.openCenterY - visual.closedCenterY) * fraction;
        visual.left.position.y = -centerY;
        visual.right.position.y = centerY;
      }
    };
    const applyGripperVisuals = () => {
      for (const visual of gripperVisuals) {
        // Physical jaw state from the physics worker wins once available;
        // circuit drives are only a pre-physics fallback.
        if (physicalGripperFractions.has(visual.key)) continue;
        const drive = grippersRef.current?.[visual.key];
        // Standalone previews without circuit drives keep the jaws open.
        setGripperVisualFraction(visual.key, drive?.openFraction ?? 1);
      }
    };
    applyGripperVisualsRef.current = applyGripperVisuals;
    applyGripperVisuals();
    const linkById = new Map(model.links.map((link) => [link.id, link]));
    for (const joint of model.joints) {
      if (joint.type === "prismatic") continue; // linear axes use their guide rails, not rotary clevis hardware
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

    let stageBuilt = false;
    let frameCamera = () => {};

    const buildStage = (bounds: THREE.Box3) => {
      const sphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0.15), 0.3);
      bounds.getBoundingSphere(sphere);
      sphere.radius = Math.max(sphere.radius, 0.08);
      const center = sphere.center;
      const floorZ = 0;
      const mobileModel = model.mobile === true;
      const deckRadius = mobileModel ? Math.max(sphere.radius * 4.5, 0.9) : Math.max(sphere.radius * 1.85, 0.34);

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

      const grid = new THREE.GridHelper(deckRadius * 2, mobileModel ? 44 : 20, 0x2b4057, 0x192a3a);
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
    ): RobotViewportTelemetry => {
      const joints: Record<string, JointTelemetry> = {};
      for (let index = 0; index < metadata.joints.length; index += 1) {
        const joint = metadata.joints[index];
        const offset = index * ROBOT_STATE_FLOATS_PER_JOINT;
        if (joint.jointType === "prismatic") {
          joints[joint.jointId] = {
            angleDeg: 0,
            targetDeg: 0,
            torqueNm: message.jointStateBuffer[offset + 2],
            enabled: message.jointStateBuffer[offset + 3] === 1,
            angularVelocityRadPerSec: 0,
            jointType: joint.jointType,
            positionMeters: message.jointStateBuffer[offset],
            targetMeters: message.jointStateBuffer[offset + 1],
            linearVelocityMPerSec: message.jointStateBuffer[offset + 4],
          };
        } else {
          joints[joint.jointId] = {
            angleDeg: radiansToDegrees(message.jointStateBuffer[offset]),
            targetDeg: radiansToDegrees(message.jointStateBuffer[offset + 1]),
            torqueNm: message.jointStateBuffer[offset + 2],
            enabled: message.jointStateBuffer[offset + 3] === 1,
            angularVelocityRadPerSec: message.jointStateBuffer[offset + 4],
            jointType: joint.jointType,
          };
        }
      }
      const grippers: Record<string, GripperTelemetry> = {};
      for (let index = 0; index < metadata.grippers.length; index += 1) {
        const gripper = metadata.grippers[index];
        const offset = index * ROBOT_STATE_FLOATS_PER_GRIPPER;
        grippers[gripper.key] = {
          openFraction: message.gripperStateBuffer[offset],
          targetFraction: message.gripperStateBuffer[offset + 1],
          jawForceN: message.gripperStateBuffer[offset + 2],
          enabled: message.gripperStateBuffer[offset + 3] === 1,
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
        grippers,
      };
    };

    const applyPhysicalGripperState = (
      message: RobotPhysicsStateMessage,
      metadata: RobotCompilationMetadata,
    ) => {
      for (let index = 0; index < metadata.grippers.length; index += 1) {
        const gripper = metadata.grippers[index];
        const offset = index * ROBOT_STATE_FLOATS_PER_GRIPPER;
        const openFraction = message.gripperStateBuffer[offset];
        physicalGripperFractions.set(gripper.key, openFraction);
        setGripperVisualFraction(gripper.key, openFraction);
      }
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
      const propBuffer = message.propPoseBuffer;
      for (let index = 0; index < propVisuals.length && index < metadata.props.length; index += 1) {
        const group = propVisuals[index].group;
        const offset = index * ROBOT_STATE_FLOATS_PER_BODY;
        group.position.set(propBuffer[offset], propBuffer[offset + 1], propBuffer[offset + 2]);
        group.quaternion.set(propBuffer[offset + 4], propBuffer[offset + 5], propBuffer[offset + 6], propBuffer[offset + 3]);
      }
      applyPhysicalGripperState(message, metadata);
      applyGripperVisuals();
    };

    const worker = new Worker(new URL("./robot-physics.worker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;
    metadataRef.current = null;
    latestStateRef.current = null;
    lastTelemetryAtRef.current = 0;
    lastFeedbackAtRef.current = 0;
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
        for (const visual of propVisuals) bounds.expandByObject(visual.group);
        buildStage(bounds);
        stageBuilt = true;
        report("ready");
      }
      const flags = lastTelemetryFlagsRef.current;
      const flagsChanged = !flags || flags.running !== message.running || flags.servoPower !== message.servoPower;
      const now = performance.now();
      const displayDue = message.forceUpdate === true || flagsChanged || now - lastTelemetryAtRef.current >= TELEMETRY_INTERVAL_MS;
      const feedbackDue = message.forceUpdate === true || flagsChanged || now - lastFeedbackAtRef.current >= FEEDBACK_INTERVAL_MS;
      if (displayDue || feedbackDue) {
        const parsed = parseTelemetry(message, metadata);
        if (displayDue) {
          lastTelemetryAtRef.current = now;
          lastTelemetryFlagsRef.current = { running: message.running, servoPower: message.servoPower };
          setTelemetry(parsed);
          const electricalResult = evaluateRobotElectrical({
            robot: model,
            drives: drivesRef.current,
            supplies: suppliesRef.current ?? {},
            telemetry: { simTimeSec: parsed.simTimeSec, joints: parsed.joints, grippers: parsed.grippers },
            tracker: uiElectricalTrackerRef.current,
          });
          uiElectricalTrackerRef.current = electricalResult.tracker;
          electricalRef.current = electricalResult;
          setLiveElectrical(electricalResult);
        }
        if (feedbackDue) {
          lastFeedbackAtRef.current = now;
          onTelemetryRef.current?.(parsed);
        }
      }
    };
    worker.onerror = (event) => {
      if (disposed) return;
      report("error", event.message || "The physics worker failed to start.");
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
      gripperDrives: grippersRef.current,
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
        getGripperOpenFractions: () => Object.fromEntries(
          gripperVisuals.map((visual) => [
            visual.key,
            physicalGripperFractions.get(visual.key)
              ?? (Number.isFinite(visual.lastFraction) ? visual.lastFraction : 1),
          ]),
        ),
        getGripperStates: () => {
          const metadata = metadataRef.current;
          const state = latestStateRef.current;
          if (!metadata || !state) return {};
          const result: Record<string, { openFraction: number; targetFraction: number; jawForceN: number; enabled: boolean }> = {};
          for (let index = 0; index < metadata.grippers.length; index += 1) {
            const offset = index * ROBOT_STATE_FLOATS_PER_GRIPPER;
            result[metadata.grippers[index].key] = {
              openFraction: state.gripperStateBuffer[offset],
              targetFraction: state.gripperStateBuffer[offset + 1],
              jawForceN: state.gripperStateBuffer[offset + 2],
              enabled: state.gripperStateBuffer[offset + 3] === 1,
            };
          }
          return result;
        },
        getPropWorldPoses: () => {
          propRoot.updateMatrixWorld(true);
          const poses: Record<string, { position: Vec3; quaternion: [number, number, number, number] }> = {};
          for (const visual of propVisuals) {
            const position = new THREE.Vector3();
            const quaternion = new THREE.Quaternion();
            visual.group.getWorldPosition(position);
            visual.group.getWorldQuaternion(quaternion);
            poses[visual.id] = {
              position: [position.x, position.y, position.z],
              quaternion: [quaternion.w, quaternion.x, quaternion.y, quaternion.z],
            };
          }
          return poses;
        },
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

    const childLinkIds = new Set(model.joints.map((joint) => joint.childLinkId));
    const mobileRootLinkId = model.links.find((link) => !childLinkIds.has(link.id))?.id ?? null;
    const followPoint = new THREE.Vector3();
    let animationFrame = 0;
    const render = () => {
      // Mobile robots drive in world space; softly track the root body so the
      // rover stays framed while the user drives it.
      if (model.mobile === true && mobileRootLinkId) {
        const rootGroup = linkGroups.get(mobileRootLinkId);
        if (rootGroup) {
          rootGroup.getWorldPosition(followPoint);
          const dx = (followPoint.x - controls.target.x) * 0.08;
          const dy = (followPoint.y - controls.target.y) * 0.08;
          if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) {
            controls.target.x += dx;
            controls.target.y += dy;
            camera.position.x += dx;
            camera.position.y += dy;
          }
        }
      }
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
      if (applyGripperVisualsRef.current === applyGripperVisuals) applyGripperVisualsRef.current = null;
      if (debugApi) clearRobotViewportDebug(debugApi);
      for (const item of disposables) item.dispose();
      environmentTexture.dispose();
      disposeRobotPartCaches();
      renderer.dispose();
      if (renderer.domElement.parentElement === stage) stage.removeChild(renderer.domElement);
      engineRef.current = null;
    };
  }, [model]);

  useEffect(() => {
    if (!telemetry) return;
    const simTime = telemetry.simTimeSec;
    const now = performance.now();
    const previousSample = lastChartSampleRef.current;
    const reset = simTime < previousSample.simTime - 0.05;
    if (!reset && now - previousSample.wall < CHART_SAMPLE_INTERVAL_MS) return;
    lastChartSampleRef.current = { simTime, wall: now };
    const electricalReadings = electricalRef.current?.readings;
    setChartState((previous) => {
      const modelChanged = previous.model !== model;
      const clear = reset || modelChanged;
      const jointId = modelChanged ? defaultChartJointId(model) : previous.jointId;
      const next: Record<string, ChartPoint[]> = clear ? {} : { ...previous.history };
      for (const [jointId, jointTelemetry] of Object.entries(telemetry.joints)) {
        const reading = electricalReadings?.[jointId];
        const point: ChartPoint = {
          t: simTime,
          angle: jointTelemetry.angleDeg,
          target: jointTelemetry.targetDeg,
          torque: jointTelemetry.torqueNm,
          current: reading?.currentA ?? 0,
          voltage: reading?.supplyVoltageV ?? 0,
        };
        const series = [...(clear ? [] : previous.history[jointId] ?? []), point];
        if (series.length > CHART_MAX_POINTS) series.splice(0, series.length - CHART_MAX_POINTS);
        next[jointId] = series;
      }
      return { model, jointId, history: next };
    });
  }, [telemetry, model]);

  const actuatedJoints: RobotJoint[] = model.joints.filter((joint) => Boolean(joint.actuator));
  const liveJointTelemetry = telemetry?.joints;
  const displayElectrical = liveElectrical ?? electrical;
  const electricalReadings = displayElectrical?.readings;
  const electricalWarnings = displayElectrical?.warnings ?? [];
  const chartJoint = model.joints.find((joint) => joint.id === chartJointId) ?? model.joints[0];
  const chartPoints = chartJoint ? chartHistory[chartJoint.id] ?? [] : [];
  const chartReading = chartJoint ? electricalReadings?.[chartJoint.id] : undefined;
  const chartLatest = chartPoints[chartPoints.length - 1];
  const chartMinAngle = chartJoint ? (jointLimits(chartJoint)?.min ?? -180) : -180;
  const chartMaxAngle = chartJoint ? (jointLimits(chartJoint)?.max ?? 180) : 180;
  const chartAngleSpan = Math.max(1e-6, chartMaxAngle - chartMinAngle);
  const chartMaxTorque = Math.max(0.001, (chartReading?.spec.maxTorqueNm ?? 1) * 1.25);
  const chartMaxCurrent = Math.max(0.001, chartReading?.spec.stallCurrentA ?? 1);
  const chartMaxVoltage = Math.max(6, (chartReading?.spec.maxVoltageV ?? 6) + 1);
  const chartX = (index: number, length: number) => 2 + (length <= 1 ? 0 : (index / (length - 1)) * 220);
  const chartY = (value: number) => 4 + (1 - clampNumber(value, 0, 1)) * 66;
  const polyline = (pick: (point: ChartPoint) => number) =>
    chartPoints.map((point, index) => `${chartX(index, chartPoints.length).toFixed(2)},${chartY(pick(point)).toFixed(2)}`).join(" ");
  const chartLines = chartPoints.length > 0 ? {
    angle: polyline((point) => (point.angle - chartMinAngle) / chartAngleSpan),
    target: polyline((point) => (point.target - chartMinAngle) / chartAngleSpan),
    torque: polyline((point) => (clampNumber(point.torque, -chartMaxTorque, chartMaxTorque) + chartMaxTorque) / (2 * chartMaxTorque)),
    current: polyline((point) => point.current / chartMaxCurrent),
    voltage: polyline((point) => point.voltage / chartMaxVoltage),
  } : null;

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
      data-electrical-warnings={String(electricalWarnings.length)}
      data-total-current={displayElectrical ? displayElectrical.totalCurrentA.toFixed(3) : ""}
      data-min-supply-voltage={displayElectrical?.minSupplyVoltageV !== null && displayElectrical?.minSupplyVoltageV !== undefined ? displayElectrical.minSupplyVoltageV.toFixed(3) : ""}
      data-sensor-feedback={(model.sensors ?? []).map((sensor) => `${sensor.jointId}:${sensor.componentId}`).join(",")}
    >
      <div ref={stageRef} className="robot-stage" />
      {status === "ready" && (
        <>
          <div className="robot-overlay-top">
            <div className="robot-caption">
              <strong>{model.name}</strong>
              <span>
                {controlled
                  ? "Live 3D physics — circuit-driven joints"
                  : "Live 3D physics — manual servo targets"}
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

                {electricalWarnings.length > 0 && (
                  <ul className="robot-warning-list" aria-label="Electrical warnings">
                    {electricalWarnings.map((warning) => (
                      <li
                        key={`${warning.code}:${warning.jointId}`}
                        data-warning-code={warning.code}
                        data-warning-joint={warning.jointId}
                      >
                        {warning.message}
                      </li>
                    ))}
                  </ul>
                )}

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
                        const limits = jointLimits(joint);
                        const rangeMin = limits?.min ?? -180;
                        const rangeMax = limits?.max ?? 180;
                        const value = clampNumber(targets[joint.id] ?? jointHomeValue(joint), rangeMin, rangeMax);
                        const isLinear = joint.type === "prismatic";
                        const step = isLinear ? 0.005 : 1;
                        return (
                          <label key={joint.id} className="robot-target-row">
                            <span>
                              <span>{joint.name}</span>
                              <output>{isLinear ? `${(value * 1000).toFixed(0)} mm` : `${value.toFixed(0)}°`}</output>
                            </span>
                            <input
                              type="range"
                              min={rangeMin}
                              max={rangeMax}
                              step={step}
                              value={value}
                              onChange={(event) => handleTargetChange(joint.id, Number(event.target.value))}
                              aria-label={`${joint.name} target ${isLinear ? "position" : "angle"}`}
                            />
                          </label>
                        );
                      })
                    )}
                  </div>
                )}

                {(model.sensors?.length ?? 0) > 0 && (
                  <div className="robot-sensor-feedback-list" aria-label="Joint feedback sensors">
                    {model.sensors!.map((binding) => {
                      const joint = model.joints.find((candidate) => candidate.id === binding.jointId);
                      const sensor = sensorComponents?.find((candidate) => candidate.id === binding.componentId);
                      return (
                        <span
                          key={binding.jointId}
                          data-feedback-joint={binding.jointId}
                          data-feedback-sensor={binding.componentId}
                          data-feedback-present={sensor ? "true" : "false"}
                        >
                          {joint?.name ?? binding.jointId} ← {sensor ? sensor.label : `${binding.componentId} (missing)`}
                        </span>
                      );
                    })}
                  </div>
                )}

                <button
                  type="button"
                  className="robot-settings-toggle"
                  onClick={() => setSettingsOpen((open) => !open)}
                  aria-expanded={settingsOpen}
                >
                  {settingsOpen ? "Hide robot inspector" : "Robot inspector"}
                </button>
                {settingsOpen && (
                  <RobotInspector
                    model={model}
                    onModelCommit={onModelCommit}
                    notice={inspectorNotice}
                    onNotice={setInspectorNotice}
                    sensorComponents={sensorComponents}
                    scene={scene}
                  />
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
                <>
                  <ul id="robot-joint-list">
                    {model.joints.map((joint) => {
                      const childIndex = model.links.findIndex((link) => link.id === joint.childLinkId);
                      const dotColor = LINK_PALETTE[(childIndex >= 0 ? childIndex : 0) % LINK_PALETTE.length];
                      const live = liveJointTelemetry?.[joint.id];
                      const reading = electricalReadings?.[joint.id];
                      const binding = lifecycle ? bindings?.[joint.id] : undefined;
                      const bindingStatus = binding?.status ?? (lifecycle && joint.actuator ? "unbound" : null);
                      const isLinear = joint.type === "prismatic";
                      const limits = jointLimits(joint);
                      const angle = live
                        ? (isLinear ? (live.positionMeters ?? 0) : live.angleDeg)
                        : jointHomeValue(joint);
                      const targetValue = lifecycle
                        ? (binding?.targetDeg ?? jointHomeValue(joint))
                        : (targets[joint.id] ?? jointHomeValue(joint));
                      const target = limits ? clampNumber(targetValue, limits.min, limits.max) : targetValue;
                      const statusText = !joint.actuator
                        ? "Passive joint"
                        : bindingStatus
                          ? bindingStatus === "active"
                            ? servoPower
                              ? reading?.flags.brownout
                                ? "Brownout · torque removed"
                                : reading?.flags.stalled
                                  ? `Stalled · ${reading.currentA.toFixed(2)} A`
                                  : reading?.flags.overCurrent
                                    ? `Over-current · ${reading.currentA.toFixed(2)} A`
                                    : reading?.flags.weakSupply
                                      ? `Weak supply · ${reading.supplyVoltageV.toFixed(2)} V`
                                      : `Active · ${formatDisplay(live?.torqueNm, 2)} N·m`
                              : "Servo power off"
                            : ROBOT_BINDING_STATUS_LABELS[bindingStatus]
                          : servoPower
                            ? `→ ${target.toFixed(0)}° · ${formatDisplay(live?.torqueNm, 2)} N·m`
                            : "Servo power off";
                      const electricalLine = lifecycle && joint.actuator
                        ? `→ ${formatDisplay(target, 1)}° · ${formatDisplay(live?.torqueNm, 2)} N·m · ${formatDisplay(reading?.currentA, 2)} A · ${formatDisplay(reading?.supplyVoltageV, 2)} V`
                        : null;
                      const warningClass = reading?.flags.brownout
                        ? " is-brownout"
                        : reading?.flags.stalled || reading?.flags.overCurrent
                          ? " is-overcurrent"
                          : reading?.flags.weakSupply
                            ? " is-weak"
                            : "";
                      return (
                        <li
                          key={joint.id}
                          className={`${warningClass.trim()}`}
                          data-joint-id={joint.id}
                          data-joint-angle={formatDisplay(angle, 2)}
                          data-joint-target={formatDisplay(target, 1)}
                          data-joint-torque={live ? formatDisplay(live.torqueNm, 3) : ""}
                          data-joint-velocity={live ? formatDisplay(live.angularVelocityRadPerSec, 3) : ""}
                          data-joint-current={reading ? formatDisplay(reading.currentA, 3) : ""}
                          data-joint-voltage={reading ? formatDisplay(reading.supplyVoltageV, 3) : ""}
                          data-electrical-status={reading?.status ?? ""}
                          data-binding-status={bindingStatus ?? ""}
                        >
                          <span className="robot-joint-dot" style={{ background: dotColor }} aria-hidden="true" />
                          <span className="robot-joint-name" title={joint.name}>{joint.name}</span>
                          <output className="robot-joint-angle">{formatDisplay(angle, 1)}°</output>
                          <small className="robot-joint-status">{statusText}</small>
                          {electricalLine && <small className="robot-joint-electrical">{electricalLine}</small>}
                        </li>
                      );
                    })}
                  </ul>
                  {model.joints.length > 0 && chartJoint && (
                    <div className="robot-electrical-chart" data-electrical-chart="true" data-chart-joint={chartJoint.id}>
                      <div className="robot-chart-tabs" role="group" aria-label="Electrical chart joint">
                        {model.joints.map((joint) => (
                          <button
                            key={joint.id}
                            type="button"
                            className={chartJoint.id === joint.id ? "active" : ""}
                            aria-pressed={chartJoint.id === joint.id}
                            onClick={() => setChartState((previous) => ({
                              model,
                              jointId: joint.id,
                              history: previous.model === model ? previous.history : {},
                            }))}
                          >
                            {joint.name}
                          </button>
                        ))}
                      </div>
                      {chartLines && chartLatest ? (
                        <>
                          <svg
                            className="robot-chart-svg"
                            viewBox="0 0 224 74"
                            preserveAspectRatio="none"
                            role="img"
                            aria-label={`${chartJoint.name} live angle, target, torque, current, and voltage chart`}
                          >
                            <line x1="2" y1="37" x2="222" y2="37" className="robot-chart-grid" />
                            <line x1="2" y1="4" x2="222" y2="4" className="robot-chart-grid" />
                            <line x1="2" y1="70" x2="222" y2="70" className="robot-chart-grid" />
                            <polyline points={chartLines.target} className="robot-chart-line is-target" />
                            <polyline points={chartLines.angle} className="robot-chart-line is-angle" />
                            <polyline points={chartLines.torque} className="robot-chart-line is-torque" />
                            <polyline points={chartLines.current} className="robot-chart-line is-current" />
                            <polyline points={chartLines.voltage} className="robot-chart-line is-voltage" />
                          </svg>
                          <div className="robot-chart-legend" aria-label="Latest electrical values">
                            <span className="is-angle">∠ {formatDisplay(chartLatest.angle, 1)}° / {formatDisplay(chartLatest.target, 1)}°</span>
                            <span className="is-torque">τ {formatDisplay(chartLatest.torque, 2)} N·m</span>
                            <span className="is-current">I {formatDisplay(chartLatest.current, 2)} A</span>
                            <span className="is-voltage">V {formatDisplay(chartLatest.voltage, 2)} V</span>
                          </div>
                        </>
                      ) : (
                        <p className="robot-chart-empty">Waiting for telemetry…</p>
                      )}
                    </div>
                  )}
                </>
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
            ? "Starting 3D physics…"
            : status === "unavailable"
              ? "3D view is unavailable in this browser."
              : errorMessage ?? "The 3D physics view could not be started."}
        </div>
      )}
    </div>
  );
}

export default RobotViewport;
