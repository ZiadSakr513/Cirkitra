import type { CircuitComponent, CircuitProject } from "./types.ts";

/**
 * Pure helpers shared by the on-canvas and 3D-viewpotentiometer controls.
 * Potentiometer wiper position is stored as a 0..100 integer percentage in
 * `component.properties.value` and read by the simulator's circuit solver.
 */

export const POT_MIN = 0;
export const POT_MAX = 100;
export const POT_DEFAULT = 50;
/** Percent change per vertical pixel while dragging (normal / Shift fine mode). */
export const POT_DRAG_PERCENT_PER_PX = 0.5;
export const POT_FINE_DRAG_PERCENT_PER_PX = 0.1;
export const POT_STEP = 1;
export const POT_FINE_STEP = 5;
export const POT_PAGE_STEP = 10;

export interface RobotPotentiometer {
  id: string;
  label: string;
  value: number;
}

export function clampPotValue(value: unknown): number {
  const numeric = typeof value === "number" && Number.isFinite(value) ? value : POT_DEFAULT;
  return Math.round(Math.min(POT_MAX, Math.max(POT_MIN, numeric)));
}

export function potValueFromComponent(
  component: Pick<CircuitComponent, "type" | "properties"> | undefined,
): number {
  if (!component || component.type !== "potentiometer") return POT_DEFAULT;
  return clampPotValue(component.properties?.value);
}

export function stepPotValue(value: number, delta: number): number {
  const safeDelta = typeof delta === "number" && Number.isFinite(delta) ? delta : 0;
  return clampPotValue(clampPotValue(value) + safeDelta);
}

/**
 * Convert a vertical drag into a new pot percentage. Dragging up increases the
 * value; holding Shift uses a fine-grained sensitivity.
 */
export function dragPotValue(startValue: number, startY: number, currentY: number, fine = false): number {
  const start = clampPotValue(startValue);
  const deltaY = (Number.isFinite(startY) ? startY : 0) - (Number.isFinite(currentY) ? currentY : startY);
  const perPixel = fine ? POT_FINE_DRAG_PERCENT_PER_PX : POT_DRAG_PERCENT_PER_PX;
  return clampPotValue(start + deltaY * perPixel);
}

/** Knob pointer angle in degrees: 0% = -135°, 50% = 0°, 100% = +135°. */
export function potAngleForValue(value: number): number {
  return -135 + clampPotValue(value) * 2.7;
}

/** Potentiometers exposed as live controls in the 3D robot viewport. */
export function potentiometersFromProject(project: Pick<CircuitProject, "components">): RobotPotentiometer[] {
  return project.components
    .filter((component) => component.type === "potentiometer")
    .map((component) => ({
      id: component.id,
      label: component.label?.trim() || "Potentiometer",
      value: potValueFromComponent(component),
    }));
}

/**
 * Return a new project with one potentiometer's `value` updated. Unrelated
 * components and all other project fields (including the `robotics` model
 * reference) are preserved so live drags never remount the 3D viewport.
 */
export function withPotValue(project: CircuitProject, componentId: string, value: number): CircuitProject {
  const index = project.components.findIndex((component) => component.id === componentId);
  if (index < 0) return project;
  const component = project.components[index];
  if (component.type !== "potentiometer") return project;
  const nextValue = clampPotValue(value);
  if (potValueFromComponent(component) === nextValue && component.properties?.value === nextValue) return project;
  const components = project.components.slice();
  components[index] = {
    ...component,
    properties: { ...component.properties, value: nextValue },
  };
  return { ...project, components };
}

/**
 * Apply in-progress potentiometer values to a project copy without touching
 * React state. Used by the live-drag fast path so the simulator solver sees
 * new wiper values every frame while Studio does not re-render.
 */
export function withPotOverrides(
  project: CircuitProject,
  overrides: ReadonlyMap<string, number>,
): CircuitProject {
  if (!overrides.size) return project;
  let next = project;
  for (const [componentId, value] of overrides) {
    next = withPotValue(next, componentId, value);
  }
  return next;
}
