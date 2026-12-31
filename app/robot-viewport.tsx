"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

import type { RoboticsProject, RobotJoint, Vec3 } from "../lib/robotics/schema.ts";
import {
  createJointHardwareGroup,
  createPartGroup,
  disposeRobotPartCaches,
} from "./robot-parts-three";

export type RobotViewportStatus = "loading" | "ready" | "unavailable" | "error";

const JOINT_PANEL_STORAGE_KEY = "cirkitra.robot-joint-panel-collapsed.v1";
const LINK_PALETTE = ["#60a5fa", "#f59e0b", "#34d399", "#a78bfa", "#f472b6", "#94a3b8", "#38bdf8", "#fb7185"];

export interface RobotViewportProps {
  model: RoboticsProject;
  onViewportStatus?: (status: RobotViewportStatus) => void;
}

interface RobotEngine {
  resetView: () => void;
}

interface RobotViewportDebugApi {
  modelName: string;
  getLinkWorldPoses: () => Record<string, { position: Vec3; quaternion: [number, number, number, number] }>;
}

function normalizeAxis(axis: Vec3): THREE.Vector3 {
  const vector = new THREE.Vector3(axis[0], axis[1], axis[2]);
  if (vector.lengthSq() < 1e-12) vector.set(0, 0, 1);
  else vector.normalize();
  return vector;
}

function addJointPivot(
  joint: RobotJoint,
  childGroup: THREE.Group,
  parentGroup: THREE.Group,
): void {
  const pivot = new THREE.Group();
  pivot.name = `joint-${joint.id}`;
  pivot.position.set(joint.origin[0], joint.origin[1], joint.origin[2]);
  pivot.quaternion.setFromAxisAngle(normalizeAxis(joint.axis), THREE.MathUtils.degToRad(joint.homeDeg));
  pivot.add(childGroup);
  parentGroup.add(pivot);
}

export function RobotViewport({ model, onViewportStatus }: RobotViewportProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<RobotEngine | null>(null);
  const onStatusRef = useRef(onViewportStatus);
  const [status, setStatus] = useState<RobotViewportStatus>("loading");
  const [jointsCollapsed, setJointsCollapsed] = useState<boolean>(() => {
    // Start collapsed so the robot preview stays uncluttered; an explicit
    // user choice (expanded or collapsed) is persisted.
    if (typeof window === "undefined") return true;
    try {
      const stored = window.localStorage.getItem(JOINT_PANEL_STORAGE_KEY);
      return stored === null ? true : stored === "1";
    } catch {
      return true;
    }
  });

  useEffect(() => {
    onStatusRef.current = onViewportStatus;
  }, [onViewportStatus]);

  const toggleJointsCollapsed = () => {
    setJointsCollapsed((previous) => {
      const next = !previous;
      try {
        window.localStorage.setItem(JOINT_PANEL_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // private mode / storage disabled — collapse still works for this mount
      }
      return next;
    });
  };

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let disposed = false;

    const report = (next: RobotViewportStatus) => {
      if (disposed) return;
      setStatus(next);
      onStatusRef.current?.(next);
    };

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
    renderer.domElement.setAttribute("aria-label", `3D robot preview: ${model.name}`);
    renderer.domElement.setAttribute("role", "img");
    stage.appendChild(renderer.domElement);

    const scene = new THREE.Scene();

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnvironment = new RoomEnvironment();
    const environmentTexture = pmrem.fromScene(roomEnvironment, 0.04).texture;
    scene.environment = environmentTexture;
    scene.environmentIntensity = 0.68;
    roomEnvironment.dispose();
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(34, 1, 0.01, 100);
    camera.up.set(0, 0, 1);
    camera.position.set(0.55, -0.8, 0.55);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.075;
    controls.screenSpacePanning = true;
    controls.minPolarAngle = 0.12;
    controls.maxPolarAngle = Math.PI * 0.495;

    // Robot frame is +Z up, matching MJCF. No world rotation is applied so
    // scene transforms line up with MuJoCo body poses.
    const robotRoot = new THREE.Group();
    robotRoot.name = "robot-root";
    scene.add(robotRoot);

    const linkGroups = new Map<string, THREE.Group>();
    for (const link of model.links) {
      const group = new THREE.Group();
      group.name = `link-${link.id}`;
      for (const part of link.parts) group.add(createPartGroup(part));
      linkGroups.set(link.id, group);
    }

    const jointByChild = new Map(model.joints.map((joint) => [joint.childLinkId, joint]));
    const childrenByParent = new Map<string, RobotJoint[]>();
    for (const joint of model.joints) {
      const siblings = childrenByParent.get(joint.parentLinkId) ?? [];
      siblings.push(joint);
      childrenByParent.set(joint.parentLinkId, siblings);
    }

    const attachedLinks = new Set<string>();
    const attachChildren = (parentLinkId: string) => {
      const parentGroup = linkGroups.get(parentLinkId);
      if (!parentGroup) return;
      for (const joint of childrenByParent.get(parentLinkId) ?? []) {
        const childGroup = linkGroups.get(joint.childLinkId);
        if (!childGroup || attachedLinks.has(joint.childLinkId)) continue;
        addJointPivot(joint, childGroup, parentGroup);
        attachedLinks.add(joint.childLinkId);
        attachChildren(joint.childLinkId);
      }
    };
    for (const link of model.links) {
      if (jointByChild.has(link.id) || attachedLinks.has(link.id)) continue;
      const rootGroup = linkGroups.get(link.id);
      if (!rootGroup) continue;
      robotRoot.add(rootGroup);
      attachedLinks.add(link.id);
      attachChildren(link.id);
    }
    for (const [linkId, group] of linkGroups) {
      if (!attachedLinks.has(linkId)) robotRoot.add(group);
    }

    // Automatic joint hardware: clevis bearing drums on pitch/roll joints,
    // slewing rings on vertical joints without authored discs.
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

    robotRoot.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(robotRoot);
    const sphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0.15), 0.3);
    if (!box.isEmpty()) box.getBoundingSphere(sphere);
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

    const rimGeometry = new THREE.TorusGeometry(deckRadius, Math.max(0.0016, deckRadius * 0.004), 8, 96);
    const rimMaterial = new THREE.MeshStandardMaterial({ color: 0x26394c, roughness: 0.55, metalness: 0.45 });
    const rim = new THREE.Mesh(rimGeometry, rimMaterial);
    rim.position.set(center.x, center.y, floorZ + 0.0005);
    scene.add(rim);

    const grid = new THREE.GridHelper(deckRadius * 2, 20, 0x2b4057, 0x192a3a);
    grid.rotation.x = Math.PI / 2;
    grid.position.set(center.x, center.y, floorZ + 0.0008);
    const gridMaterial = grid.material as THREE.Material;
    gridMaterial.transparent = true;
    gridMaterial.opacity = 0.34;
    gridMaterial.depthWrite = false;
    scene.add(grid);

    scene.add(new THREE.HemisphereLight(0xbfd8ff, 0x1a2230, 0.32));
    const keyLight = new THREE.DirectionalLight(0xfff4e6, 2.35);
    keyLight.position.set(center.x + 1.1, center.y - 1.55, Math.max(1.4, center.z + 1.8));
    keyLight.target.position.set(center.x, center.y, Math.max(0.08, center.z * 0.85));
    keyLight.castShadow = true;
    const shadowSize = coarsePointer ? 1024 : 2048;
    keyLight.shadow.mapSize.set(shadowSize, shadowSize);
    const shadowExtent = Math.max(0.5, sphere.radius * 2.1);
    keyLight.shadow.camera.left = -shadowExtent;
    keyLight.shadow.camera.right = shadowExtent;
    keyLight.shadow.camera.top = shadowExtent;
    keyLight.shadow.camera.bottom = -shadowExtent;
    keyLight.shadow.camera.near = 0.1;
    keyLight.shadow.camera.far = Math.max(6, keyLight.position.distanceTo(keyLight.target.position) + shadowExtent * 2.5);
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.012;
    keyLight.shadow.radius = 2.2;
    scene.add(keyLight, keyLight.target);
    const fillLight = new THREE.DirectionalLight(0x9fc6ff, 0.85);
    fillLight.position.set(center.x - 1.9, center.y - 0.7, 1.5);
    scene.add(fillLight);
    const rimLight = new THREE.DirectionalLight(0x7dd3fc, 1.35);
    rimLight.position.set(center.x - 1.4, center.y + 1.8, 1.9);
    scene.add(rimLight);

    const frameCamera = () => {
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
    frameCamera();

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
      (window as unknown as { __cirkitraRobotViewport?: RobotViewportDebugApi }).__cirkitraRobotViewport = debugApi;
    }

    let animationFrame = 0;
    const render = () => {
      controls.update();
      renderer.render(scene, camera);
      animationFrame = requestAnimationFrame(render);
    };
    animationFrame = requestAnimationFrame(render);

    engineRef.current = { resetView: frameCamera };
    queueMicrotask(() => report("ready"));

    return () => {
      disposed = true;
      cancelAnimationFrame(animationFrame);
      resizeObserver.disconnect();
      controls.dispose();
      if (debugApi) {
        const target = window as unknown as { __cirkitraRobotViewport?: RobotViewportDebugApi };
        if (target.__cirkitraRobotViewport === debugApi) delete target.__cirkitraRobotViewport;
      }
      environmentTexture.dispose();
      deckGeometry.dispose();
      deckMaterial.dispose();
      rimGeometry.dispose();
      rimMaterial.dispose();
      grid.geometry.dispose();
      gridMaterial.dispose();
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
      data-robot-joints={model.joints.length}
      data-viewport-status={status}
      data-robot-model={model.name}
    >
      <div ref={stageRef} className="robot-stage" />
      {status === "ready" && (
        <>
          <div className="robot-overlay-top">
            <div className="robot-caption">
              <strong>{model.name}</strong>
              <span>Static mechanical preview — joints at home pose</span>
            </div>
            <button
              type="button"
              className="robot-reset-view"
              onClick={() => engineRef.current?.resetView()}
            >
              Reset view
            </button>
          </div>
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
                    return (
                      <li
                        key={joint.id}
                        data-joint-id={joint.id}
                        data-joint-home-angle={joint.homeDeg.toFixed(1)}
                      >
                        <span className="robot-joint-dot" style={{ background: dotColor }} aria-hidden="true" />
                        <span className="robot-joint-name" title={joint.name}>{joint.name}</span>
                        <output className="robot-joint-angle">{joint.homeDeg.toFixed(1)}°</output>
                        <small className="robot-joint-status">Home pose</small>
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
