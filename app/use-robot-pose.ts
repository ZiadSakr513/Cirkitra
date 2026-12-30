"use client";

import { useCallback, useEffect, useMemo, useRef, type MutableRefObject } from "react";

import type { CircuitProject } from "../lib/circuit/types.ts";
import {
  homeJointAngles,
  resolveJointCommands,
  stepJointAngles,
  type JointCommand,
} from "../lib/robotics/bridge.ts";
import type { RoboticsProject } from "../lib/robotics/schema.ts";
import type { SimulatorSnapshot } from "../lib/simulator/types.ts";
import type { RobotJointDisplayStatus } from "./robot-viewport";

export interface RobotPoseRuntime {
  /** Stable getter returning the latest smoothed joint angles (degrees). */
  getAngles: () => Record<string, number>;
  anglesRef: MutableRefObject<Record<string, number>>;
  commands: JointCommand[];
  jointStatus: Record<string, RobotJointDisplayStatus>;
}

/**
 * Bridges the 2D circuit simulator snapshot into smoothed 3D joint angles.
 * Motion runs in its own animation-frame loop so the viewport can stay
 * declarative and studio re-renders are not required per frame.
 */
export function useRobotPose({
  robot,
  project,
  snapshot,
  getSnapshot,
}: {
  robot: RoboticsProject | null;
  project: CircuitProject;
  snapshot: SimulatorSnapshot;
  /** Optional live snapshot getter so animation can stay 60fps while React snapshot updates are throttled/suppressed. */
  getSnapshot?: () => SimulatorSnapshot;
}): RobotPoseRuntime {
  const anglesRef = useRef<Record<string, number>>({});
  const commands = useMemo(
    () => (robot ? resolveJointCommands(project, robot, snapshot) : []),
    [project, robot, snapshot],
  );
  const commandsRef = useRef(commands);
  const snapshotRef = useRef(snapshot);
  const projectRef = useRef(project);
  const getSnapshotRef = useRef(getSnapshot);
  useEffect(() => {
    commandsRef.current = commands;
  }, [commands]);
  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);
  useEffect(() => {
    projectRef.current = project;
  }, [project]);
  useEffect(() => {
    getSnapshotRef.current = getSnapshot;
  }, [getSnapshot]);

  // New robot model: start from its home pose.
  useEffect(() => {
    anglesRef.current = robot ? homeJointAngles(robot) : {};
  }, [robot]);

  const status = snapshot.status;
  // Reset/idle returns every joint to its configured home angle.
  useEffect(() => {
    if (!robot || status !== "idle") return;
    anglesRef.current = homeJointAngles(robot);
  }, [robot, status]);

  // Ease angles toward active commands while the simulation is running.
  // Commands are resolved from the live simulator snapshot when available so
  // the robot keeps moving at 60fps even while React snapshot updates are held
  // back during a live potentiometer drag.
  useEffect(() => {
    if (!robot || status !== "running") return;
    let frame = 0;
    let previousTime = 0;
    let lastCommandsSnapshot: SimulatorSnapshot | null = null;
    const tick = (now: number) => {
      const elapsedSeconds = previousTime === 0 ? 0 : Math.max(0, Math.min(0.05, (now - previousTime) / 1000));
      previousTime = now;
      const liveSnapshot = getSnapshotRef.current?.() ?? snapshotRef.current;
      if (liveSnapshot !== lastCommandsSnapshot) {
        lastCommandsSnapshot = liveSnapshot;
        commandsRef.current = resolveJointCommands(projectRef.current, robot, liveSnapshot);
      }
      anglesRef.current = stepJointAngles({
        previous: anglesRef.current,
        commands: commandsRef.current,
        model: robot,
        elapsedSeconds,
        playbackSpeed: Number.isFinite(liveSnapshot.speed) ? liveSnapshot.speed : 1,
        status: "running",
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [robot, status]);

  const getAngles = useCallback(() => anglesRef.current, []);

  const jointStatus = useMemo<Record<string, RobotJointDisplayStatus>>(() => {
    if (!robot) return {};
    const byJoint = new Map(commands.map((command) => [command.jointId, command]));
    const result: Record<string, RobotJointDisplayStatus> = {};
    for (const joint of robot.joints) {
      const command = byJoint.get(joint.id);
      result[joint.id] = command?.active ? "active" : command?.reason ?? "unbound";
    }
    return result;
  }, [robot, commands]);

  return { getAngles, anglesRef, commands, jointStatus };
}
