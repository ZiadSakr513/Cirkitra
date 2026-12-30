import { Matrix4, Quaternion, Vector3 } from "three";

import type { RoboticsProject, RobotJoint, Vec3 } from "./schema.ts";

/** World pose of a link in meters / unit quaternion [x, y, z, w]. +Z up. */
export interface LinkPose {
  position: Vec3;
  quaternion: [number, number, number, number];
}

/** World pose for every link in the robot, keyed by link id. */
export type RobotPose = Record<string, LinkPose>;

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Clamp a joint angle to its limits; non-finite input falls back to homeDeg. */
export function clampJointAngle(joint: Pick<RobotJoint, "limits" | "homeDeg">, angleDeg: unknown): number {
  const raw = finiteOr(angleDeg, joint.homeDeg);
  return Math.min(joint.limits.maxDeg, Math.max(joint.limits.minDeg, raw));
}

/** Normalize an angle map to include every joint, clamped and finite. */
export function clampJointAngles(
  model: RoboticsProject,
  anglesDeg: Readonly<Record<string, number>> = {},
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const joint of model.joints) {
    result[joint.id] = clampJointAngle(joint, anglesDeg[joint.id]);
  }
  return result;
}

function normalizedAxis(axis: Vec3): Vector3 {
  const vector = new Vector3(axis[0], axis[1], axis[2]);
  if (vector.lengthSq() < 1e-12) return new Vector3(0, 0, 1);
  return vector.normalize();
}

/**
 * Forward kinematics: root link at the origin, each joint applies
 * parentWorld × Translate(origin) × Rotate(axis, angle). Pure math; safe in Node.
 */
export function solveRobotPose(
  model: RoboticsProject,
  anglesDeg: Readonly<Record<string, number>> = {},
): RobotPose {
  const angles = clampJointAngles(model, anglesDeg);
  const jointByChild = new Map<string, RobotJoint>();
  const childrenByParent = new Map<string, Array<{ joint: RobotJoint; childId: string }>>();
  for (const joint of model.joints) {
    if (!jointByChild.has(joint.childLinkId)) jointByChild.set(joint.childLinkId, joint);
    const list = childrenByParent.get(joint.parentLinkId) ?? [];
    list.push({ joint, childId: joint.childLinkId });
    childrenByParent.set(joint.parentLinkId, list);
  }

  const roots = model.links.filter((link) => !jointByChild.has(link.id));
  const worldMatrices = new Map<string, Matrix4>();
  const identity = new Matrix4();
  const stack: Array<{ linkId: string; matrix: Matrix4 }> = [];
  for (const root of roots) stack.push({ linkId: root.id, matrix: identity });

  while (stack.length) {
    const current = stack.pop()!;
    if (worldMatrices.has(current.linkId)) continue;
    worldMatrices.set(current.linkId, current.matrix);
    for (const { joint, childId } of childrenByParent.get(current.linkId) ?? []) {
      if (worldMatrices.has(childId)) continue;
      const translation = new Matrix4().makeTranslation(joint.origin[0], joint.origin[1], joint.origin[2]);
      const rotation = new Matrix4().makeRotationAxis(
        normalizedAxis(joint.axis),
        (angles[joint.id] * Math.PI) / 180,
      );
      const childMatrix = current.matrix.clone().multiply(translation).multiply(rotation);
      stack.push({ linkId: childId, matrix: childMatrix });
    }
  }

  const pose: RobotPose = {};
  const position = new Vector3();
  const quaternion = new Quaternion();
  const scale = new Vector3();
  for (const link of model.links) {
    const matrix = worldMatrices.get(link.id) ?? new Matrix4();
    matrix.decompose(position, quaternion, scale);
    pose[link.id] = {
      position: [position.x, position.y, position.z],
      quaternion: [quaternion.x, quaternion.y, quaternion.z, quaternion.w],
    };
  }
  return pose;
}
