import type { CircuitProject } from "../circuit/types.ts";
import { jointHomeValue, type RoboticsProject } from "./schema.ts";

/** Circuit components whose angle property can mirror a robot joint. */
export const ROBOT_ANGLE_SENSOR_TYPES = ["as5600-magnetic-encoder"] as const;

export interface RobotSensorReading {
  componentId: string;
  jointId: string;
  jointName: string;
  /** Sensor shaft angle mapped into [0, 360). */
  angleDeg: number;
  /** Raw physical joint angle in degrees. */
  jointAngleDeg: number;
  /** True when the circuit contains a supported angle sensor with this id. */
  present: boolean;
}

export function isRobotAngleSensorType(type: string): boolean {
  return (ROBOT_ANGLE_SENSOR_TYPES as readonly string[]).includes(type);
}

/**
 * AS5600-style magnetic encoders report one mechanical turn as 0..360°.
 * Physical joint limits may be negative, so normalize and keep full turns
 * wrapped deterministically (for example -30° -> 330°).
 */
export function normalizeSensorAngleDeg(angleDeg: number): number {
  if (!Number.isFinite(angleDeg)) return 0;
  let wrapped = angleDeg % 360;
  if (wrapped < 0) wrapped += 360;
  const rounded = Number(wrapped.toFixed(6));
  return rounded >= 360 ? 0 : Object.is(rounded, -0) ? 0 : rounded;
}

export function resolveRobotSensorReadings(
  robot: RoboticsProject,
  project: CircuitProject | null | undefined,
  jointAngles: Readonly<Record<string, number>> = {},
): RobotSensorReading[] {
  const sensors = robot.sensors;
  if (!sensors?.length) return [];
  const jointById = new Map(robot.joints.map((joint) => [joint.id, joint]));
  const componentById = new Map((project?.components ?? []).map((component) => [component.id, component]));
  return sensors.map((binding) => {
    const joint = jointById.get(binding.jointId);
    const requested = jointAngles[binding.jointId];
    const jointAngleDeg = typeof requested === "number" && Number.isFinite(requested)
      ? requested
      : joint ? jointHomeValue(joint) : 0;
    const component = componentById.get(binding.componentId);
    return {
      componentId: binding.componentId,
      jointId: binding.jointId,
      jointName: joint?.name ?? binding.jointId,
      angleDeg: normalizeSensorAngleDeg(jointAngleDeg),
      jointAngleDeg,
      present: Boolean(component && isRobotAngleSensorType(component.type)),
    };
  });
}

/**
 * Return a project copy whose bound angle sensors carry live physical joint
 * angles. Unbound components, wires, and all other properties are untouched.
 * The returned project is a live override; it must not be committed to history.
 */
export function applyRobotSensorFeedback(
  project: CircuitProject,
  robot: RoboticsProject,
  jointAngles: Readonly<Record<string, number>> = {},
): CircuitProject {
  const readings = resolveRobotSensorReadings(robot, project, jointAngles);
  if (!readings.length) return project;
  const byComponent = new Map(
    readings.filter((reading) => reading.present).map((reading) => [reading.componentId, reading.angleDeg]),
  );
  if (byComponent.size === 0) return project;
  let changed = false;
  const components = project.components.map((component) => {
    const angleDeg = byComponent.get(component.id);
    if (angleDeg === undefined || component.properties?.angleDeg === angleDeg) return component;
    changed = true;
    return { ...component, properties: { ...component.properties, angleDeg } };
  });
  return changed ? { ...project, components } : project;
}
