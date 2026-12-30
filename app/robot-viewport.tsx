"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

import type { RobotPotentiometer } from "../lib/circuit/potentiometer.ts";
import { clampJointAngles, solveRobotPose } from "../lib/robotics/kinematics.ts";
import type { RoboticsProject } from "../lib/robotics/schema.ts";
import { RobotInputControls } from "./robot-input-controls";
import {
  createClevisJointGroup,
  createLegacyGeometryGroup,
  createPartGroup,
  createSlewingRingGroup,
  disposeRobotPartCaches,
} from "./robot-parts-three";

export type RobotViewportStatus = "loading" | "ready" | "unavailable" | "error";

const JOINT_PANEL_STORAGE_KEY = "cirkitra.robot-joint-panel-collapsed.v1";

export type RobotJointDisplayStatus =
  | "idle"
  | "active"
  | "unbound"
  | "component-missing"
  | "not-servo"
  | "servo-not-wired"
  | "servo-not-attached"
  | "unpowered";

export interface RobotViewportProps {
  model: RoboticsProject;
  jointAngles?: Readonly<Record<string, number>>;
  /** Optional live source (read every animation frame) for smooth motion without React re-renders. */
  getLiveAngles?: () => Readonly<Record<string, number>>;
  jointStatus?: Readonly<Record<string, RobotJointDisplayStatus>>;
  /** Potentiometers in the current circuit, exposed as live knobs in the viewport. */
  potentiometers?: readonly RobotPotentiometer[];
  onPotentiometerInput?: (componentId: string, value: number) => void;
  onPotentiometerCommit?: (componentId: string, value: number) => void;
  onPotentiometerCancel?: (componentId: string) => void;
  onPotentiometerGestureStart?: () => void;
  onViewportStatus?: (status: RobotViewportStatus) => void;
}

const LINK_PALETTE = ["#60a5fa", "#f59e0b", "#34d399", "#a78bfa", "#f472b6", "#94a3b8", "#38bdf8", "#fb7185"];

const STATUS_LABELS: Record<RobotJointDisplayStatus, string> = {
  idle: "Bound",
  active: "Moving · bound",
  unbound: "Unbound",
  "component-missing": "Servo missing",
  "not-servo": "Not a servo",
  "servo-not-wired": "Servo not wired",
  "servo-not-attached": "Servo not attached",
  unpowered: "Unpowered",
};

type RobotEngine = {
  applyAngles: (angles: Readonly<Record<string, number>>) => void;
  resetView: () => void;
};

export function RobotViewport({
  model,
  jointAngles,
  getLiveAngles,
  jointStatus,
  potentiometers,
  onPotentiometerInput,
  onPotentiometerCommit,
  onPotentiometerCancel,
  onPotentiometerGestureStart,
  onViewportStatus,
}: RobotViewportProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<RobotEngine | null>(null);
  const onStatusRef = useRef(onViewportStatus);
  const getLiveAnglesRef = useRef(getLiveAngles);
  const [status, setStatus] = useState<RobotViewportStatus>("loading");
  const [jointsCollapsed, setJointsCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem(JOINT_PANEL_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggleJointsCollapsed = () => {
    setJointsCollapsed((previous) => {
      const next = !previous;
      try {
        window.localStorage.setItem(JOINT_PANEL_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // ignore storage failures (private mode / disabled storage)
      }
      return next;
    });
  };

  const normalizedAngles = useMemo(
    () => clampJointAngles(model, jointAngles ?? {}),
    [model, jointAngles],
  );
  const anglesRef = useRef(normalizedAngles);
  const [displayAngles, setDisplayAngles] = useState<Record<string, number>>(normalizedAngles);

  useEffect(() => {
    onStatusRef.current = onViewportStatus;
  }, [onViewportStatus]);

  useEffect(() => {
    getLiveAnglesRef.current = getLiveAngles;
  }, [getLiveAngles]);

  useEffect(() => {
    anglesRef.current = normalizedAngles;
    engineRef.current?.applyAngles(normalizedAngles);
  }, [normalizedAngles]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const report = (next: RobotViewportStatus) => {
      setStatus(next);
      onStatusRef.current?.(next);
    };

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    } catch {
      report("unavailable");
      return;
    }
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.03;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;

    const scene = new THREE.Scene();

    const coarsePointer = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, coarsePointer ? 1.6 : 2));
    renderer.domElement.className = "robot-canvas";
    renderer.domElement.setAttribute("aria-label", `3D robot preview: ${model.name}`);
    renderer.domElement.setAttribute("role", "img");
    stage.appendChild(renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnvironment = new RoomEnvironment();
    const environmentTexture = pmrem.fromScene(roomEnvironment, 0.04).texture;
    scene.environment = environmentTexture;
    scene.environmentIntensity = 0.68;
    roomEnvironment.dispose();
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(34, 1, 0.01, 100);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.075;
    controls.screenSpacePanning = true;
    controls.minPolarAngle = 0.12;
    controls.maxPolarAngle = Math.PI * 0.495;

    // Robot model is +Z up; three.js is +Y up. Rotate the whole robot root once.
    const robotRoot = new THREE.Group();
    robotRoot.rotation.x = -Math.PI / 2;
    scene.add(robotRoot);

    const linkGroups = new Map<string, THREE.Group>();
    const paletteForLink = new Map(model.links.map((link, index) => [link.id, LINK_PALETTE[index % LINK_PALETTE.length]]));

    for (const link of model.links) {
      const group = new THREE.Group();
      group.name = link.id;
      const fallbackColor = paletteForLink.get(link.id) ?? LINK_PALETTE[0];
      if (link.parts?.length) {
        for (const part of link.parts) group.add(createPartGroup(part));
      } else if (link.geometry?.length) {
        group.add(createLegacyGeometryGroup(link.geometry, fallbackColor));
      }
      robotRoot.add(group);
      linkGroups.set(link.id, group);
    }

    // Automatic mechanical joint hardware: bearing drum + caps + hex bolts on
    // every joint (or a slewing ring on vertical joints without authored discs).
    const linkById = new Map(model.links.map((link) => [link.id, link]));
    for (const joint of model.joints) {
      const parentGroup = linkGroups.get(joint.parentLinkId);
      if (!parentGroup) continue;
      const axis = joint.axis;
      const axisLength = Math.hypot(axis[0], axis[1], axis[2]) || 1;
      const vertical = Math.abs(axis[2] / axisLength) > 0.9;
      const hasAuthoredDisc = [joint.parentLinkId, joint.childLinkId].some((linkId) =>
        linkById.get(linkId)?.parts?.some((part) => part.kind === "disc"),
      );
      let jointGroup: THREE.Group | null = null;
      if (vertical) {
        if (!hasAuthoredDisc) jointGroup = createSlewingRingGroup(axis);
      } else {
        jointGroup = createClevisJointGroup(axis);
      }
      if (!jointGroup) continue;
      jointGroup.position.set(joint.origin[0], joint.origin[1], joint.origin[2]);
      parentGroup.add(jointGroup);
    }

    const applyAngles = (angles: Readonly<Record<string, number>>) => {
      const pose = solveRobotPose(model, angles);
      for (const [linkId, group] of linkGroups) {
        const linkPose = pose[linkId];
        if (!linkPose) continue;
        group.position.set(linkPose.position[0], linkPose.position[1], linkPose.position[2]);
        group.quaternion.set(linkPose.quaternion[0], linkPose.quaternion[1], linkPose.quaternion[2], linkPose.quaternion[3]);
      }
    };

    applyAngles(anglesRef.current);
    robotRoot.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(robotRoot);
    const sphere = new THREE.Sphere(new THREE.Vector3(0, 0.1, 0), 0.3);
    if (!box.isEmpty()) box.getBoundingSphere(sphere);
    sphere.radius = Math.max(sphere.radius, 0.05);
    const center = sphere.center;

    // Studio deck + rim + environment-driven lights.
    const deckRadius = Math.max(sphere.radius * 2.4, 0.38);
    const deckGeometry = new THREE.CircleGeometry(deckRadius, 72);
    const deckMaterial = new THREE.MeshStandardMaterial({ color: 0x0a1118, roughness: 0.94, metalness: 0.06 });
    const deck = new THREE.Mesh(deckGeometry, deckMaterial);
    deck.rotation.x = -Math.PI / 2;
    deck.position.set(center.x, -0.0006, center.z);
    deck.receiveShadow = true;
    scene.add(deck);
    const rimGeometry = new THREE.TorusGeometry(deckRadius, Math.max(0.0014, deckRadius * 0.0035), 8, 96);
    const rimMaterial = new THREE.MeshStandardMaterial({ color: 0x223242, roughness: 0.6, metalness: 0.4 });
    const rim = new THREE.Mesh(rimGeometry, rimMaterial);
    rim.rotation.x = Math.PI / 2;
    rim.position.set(center.x, 0.0005, center.z);
    scene.add(rim);

    scene.add(new THREE.HemisphereLight(0xbfd8ff, 0x1a2230, 0.28));
    const keyLight = new THREE.DirectionalLight(0xfff4e6, 2.1);
    keyLight.position.set(center.x + 1.5, 2.5, center.z + 1.9);
    keyLight.target.position.set(center.x, Math.max(0.05, center.y * 0.75), center.z);
    keyLight.castShadow = true;
    const shadowSize = coarsePointer ? 1024 : 2048;
    keyLight.shadow.mapSize.set(shadowSize, shadowSize);
    const shadowExtent = Math.max(0.65, sphere.radius * 2.1);
    const shadowDistance = keyLight.position.distanceTo(keyLight.target.position);
    keyLight.shadow.camera.near = 0.1;
    keyLight.shadow.camera.far = Math.max(6, shadowDistance + shadowExtent * 2.5);
    keyLight.shadow.camera.left = -shadowExtent;
    keyLight.shadow.camera.right = shadowExtent;
    keyLight.shadow.camera.top = shadowExtent;
    keyLight.shadow.camera.bottom = -shadowExtent;
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.012;
    keyLight.shadow.radius = 2.5;
    scene.add(keyLight);
    scene.add(keyLight.target);
    const fillLight = new THREE.DirectionalLight(0x9fc6ff, 0.72);
    fillLight.position.set(center.x - 2.2, 1.5, center.z + 1.5);
    scene.add(fillLight);
    const rimLight = new THREE.DirectionalLight(0x7dd3fc, 1.25);
    rimLight.position.set(center.x - 1.7, 2.1, center.z - 2.3);
    scene.add(rimLight);

    const frameCamera = () => {
      const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
      const distance = (sphere.radius / Math.sin(halfFov)) * 1.12;
      const direction = new THREE.Vector3(1.15, 0.64, 1.25).normalize();
      camera.position.copy(center).addScaledVector(direction, distance);
      camera.near = Math.max(0.005, distance / 100);
      camera.far = distance * 30;
      camera.updateProjectionMatrix();
      controls.target.copy(center);
      controls.minDistance = Math.max(0.06, sphere.radius * 0.38);
      controls.maxDistance = Math.max(4, sphere.radius * 14);
      controls.update();
    };

    const resize = () => {
      const width = stage.clientWidth;
      const height = stage.clientHeight;
      if (width <= 0 || height <= 0) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    resize();
    frameCamera();

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(stage);

    let animationFrame = 0;
    let lastPoseSignature = "";
    let displayDirty = false;
    let lastDisplayAt = 0;
    let latestAngles: Readonly<Record<string, number>> = anglesRef.current;

    const poseSignature = (values: Readonly<Record<string, number>>) =>
      model.joints.map((joint) => `${joint.id}:${(values[joint.id] ?? joint.homeDeg).toFixed(2)}`).join("|");

    const render = (now: number) => {
      const live = getLiveAnglesRef.current?.();
      const source = live ?? anglesRef.current;
      const signature = poseSignature(source);
      if (signature !== lastPoseSignature) {
        lastPoseSignature = signature;
        latestAngles = source;
        applyAngles(source);
        displayDirty = true;
      }
      if (displayDirty && (lastDisplayAt === 0 || now - lastDisplayAt > 100)) {
        displayDirty = false;
        lastDisplayAt = now;
        setDisplayAngles({ ...latestAngles });
      }
      controls.update();
      renderer.render(scene, camera);
      animationFrame = requestAnimationFrame(render);
    };
    animationFrame = requestAnimationFrame(render);

    engineRef.current = { applyAngles, resetView: frameCamera };
    report("ready");

    return () => {
      cancelAnimationFrame(animationFrame);
      resizeObserver.disconnect();
      controls.dispose();
      environmentTexture.dispose();
      deckGeometry.dispose();
      deckMaterial.dispose();
      rimGeometry.dispose();
      rimMaterial.dispose();
      keyLight.shadow.dispose();
      disposeRobotPartCaches();
      renderer.dispose();
      if (renderer.domElement.parentElement === stage) stage.removeChild(renderer.domElement);
      engineRef.current = null;
    };
  }, [model]);

  return (
    <div
      className={`robot-viewport robot-viewport-${status}`}
      data-robot-links={model.links.length}
      data-viewport-status={status}
    >
      <div ref={stageRef} className="robot-stage" />
      {status === "ready" && (
        <>
          <div className="robot-overlay-top">
            <div className="robot-caption">
              <strong>{model.name}</strong>
              <span>Kinematic preview — joints follow servo commands</span>
            </div>
            <button type="button" className="robot-reset-view" onClick={() => engineRef.current?.resetView()}>
              Reset view
            </button>
          </div>
          {potentiometers && potentiometers.length > 0 && onPotentiometerInput && onPotentiometerCommit && (
            <RobotInputControls
              potentiometers={potentiometers}
              onPotentiometerInput={onPotentiometerInput}
              onPotentiometerCommit={onPotentiometerCommit}
              onPotentiometerCancel={onPotentiometerCancel}
              onPotentiometerGestureStart={onPotentiometerGestureStart}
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
                <span className="robot-joint-summary">{model.links.length} links · {model.joints.length} joints</span>
                <span className="robot-joint-toggle" aria-hidden="true">{jointsCollapsed ? "+" : "−"}</span>
              </button>
              {!jointsCollapsed && (
              <ul id="robot-joint-list">
                {model.joints.map((joint) => {
                  const angle = displayAngles[joint.id] ?? joint.homeDeg;
                  const jointDisplayStatus: RobotJointDisplayStatus = jointStatus?.[joint.id] ?? (joint.actuator ? "idle" : "unbound");
                  const childIndex = model.links.findIndex((link) => link.id === joint.childLinkId);
                  const dotColor = LINK_PALETTE[(childIndex >= 0 ? childIndex : 0) % LINK_PALETTE.length];
                  return (
                    <li
                      key={joint.id}
                      data-joint-id={joint.id}
                      data-joint-angle={angle.toFixed(1)}
                      data-joint-status={jointDisplayStatus}
                    >
                      <span className="robot-joint-dot" style={{ background: dotColor }} aria-hidden="true" />
                      <span className="robot-joint-name">{joint.name}</span>
                      <output className="robot-joint-angle">{angle.toFixed(1)}°</output>
                      <small className={`robot-joint-status status-${jointDisplayStatus}`}>{STATUS_LABELS[jointDisplayStatus]}</small>
                    </li>
                  );
                })}
              </ul>
              )}
            </div>
          </div>
        </>
      )}
      {status !== "ready" && (
        <div className="robot-fallback" role="status">
          {status === "loading"
            ? "Loading 3D view…"
            : status === "unavailable"
              ? "3D view is unavailable in this browser."
              : "The 3D view could not be started."}
        </div>
      )}
    </div>
  );
}

export default RobotViewport;
