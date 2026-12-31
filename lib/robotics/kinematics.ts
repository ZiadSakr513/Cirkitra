import {
  mat3Identity,
  mat3Mul,
  mat3Vec,
  vecAdd,
  vecScale,
  type Mat3,
} from "./math.ts";
import type { RoboticsProject, RobotJoint, Vec3 } from "./schema.ts";

export interface LinkPose {
  position: Vec3;
  rotation: Mat3;
}

function normalize(v: Vec3): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2]);
  if (!(length > 0)) return [0, 0, 1];
  return [v[0] / length, v[1] / length, v[2] / length];
}

/** Rotation matrix about an arbitrary axis (Rodrigues formula). */
export function rotationAboutAxis(axis: Vec3, angleRad: number): Mat3 {
  const [x, y, z] = normalize(axis);
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const t = 1 - c;
  return [
    t * x * x + c, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  ];
}

/** Native home values: radians for hinge joints, meters for prismatic joints. */
export function homeJointValuesNative(robot: RoboticsProject): Record<string, number> {
  const values: Record<string, number> = {};
  for (const joint of robot.joints) {
    values[joint.id] = joint.type === "prismatic"
      ? joint.homeMeters
      : (joint.homeDeg * Math.PI) / 180;
  }
  return values;
}

/**
 * Forward kinematics for the link tree at a set of joint values (radians for
 * hinge joints, meters for prismatic). Omitted joints use their home value.
 * The root link sits at the world origin with identity rotation.
 */
export function computeLinkPoses(
  robot: RoboticsProject,
  jointValues: Record<string, number> = {},
): Record<string, LinkPose> {
  const childJointByChild = new Map<string, RobotJoint>();
  const childrenByParent = new Map<string, RobotJoint[]>();
  for (const joint of robot.joints) {
    childJointByChild.set(joint.childLinkId, joint);
    const list = childrenByParent.get(joint.parentLinkId) ?? [];
    list.push(joint);
    childrenByParent.set(joint.parentLinkId, list);
  }
  const root = robot.links.find((link) => !childJointByChild.has(link.id)) ?? robot.links[0];
  const poses: Record<string, LinkPose> = {};
  if (!root) return poses;
  const home = homeJointValuesNative(robot);
  poses[root.id] = { position: [0, 0, 0], rotation: mat3Identity() };

  const visit = (linkId: string) => {
    const parentPose = poses[linkId];
    if (!parentPose) return;
    for (const joint of childrenByParent.get(linkId) ?? []) {
      const value = jointValues[joint.id] ?? home[joint.id] ?? 0;
      const axis = normalize(joint.axis);
      const originWorld = vecAdd(parentPose.position, mat3Vec(parentPose.rotation, joint.origin));
      if (joint.type === "prismatic") {
        poses[joint.childLinkId] = {
          position: vecAdd(originWorld, mat3Vec(parentPose.rotation, vecScale(axis, value))),
          rotation: parentPose.rotation,
        };
      } else {
        poses[joint.childLinkId] = {
          position: originWorld,
          rotation: mat3Mul(parentPose.rotation, rotationAboutAxis(axis, value)),
        };
      }
      visit(joint.childLinkId);
    }
  };

  visit(root.id);
  return poses;
}

export function poseWorldPoint(pose: LinkPose, localPoint: Vec3): Vec3 {
  return vecAdd(pose.position, mat3Vec(pose.rotation, localPoint));
}

export function poseWorldDirection(pose: LinkPose, localDirection: Vec3): Vec3 {
  return mat3Vec(pose.rotation, localDirection);
}
