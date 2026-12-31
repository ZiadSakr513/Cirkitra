import type { CircuitComponent, CircuitProject } from "./types.ts";

export const POT_MIN = 0;
export const POT_MAX = 100;
export const POT_DEFAULT = 50;
/** The schematic dial wiper sweeps 270 degrees across the full travel. */
export const POT_SWEEP_DEG = 270;
export const POT_DEG_PER_PERCENT = POT_SWEEP_DEG / POT_MAX;
export const POT_KEY_STEP = 1;
export const POT_PAGE_STEP = 10;
export const POT_WHEEL_STEP = 2;
export const POT_DRAG_TRAVEL_PX = 140;

export type PotValueOverrides = Readonly<Record<string, number>>;

function finiteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Clamp to 0..100 at whole-percent precision; non-finite values use the fallback. */
export function clampPotValue(value: unknown, fallback: number = POT_DEFAULT): number {
  const parsed = finiteNumber(value);
  const fallbackNumber = finiteNumber(fallback) ?? POT_DEFAULT;
  const next = parsed ?? fallbackNumber;
  return Math.round(Math.min(POT_MAX, Math.max(POT_MIN, next)));
}

/** Set a pot value from the current value when the incoming value is unusable. */
export function setPotValue(current: unknown, next: unknown): number {
  return clampPotValue(next, clampPotValue(current));
}

/** Wiper rotation in degrees for the schematic dial (0% = 0°, 100% = 270°). */
export function potAngleDeg(value: unknown): number {
  return clampPotValue(value) * POT_DEG_PER_PERCENT;
}

/** Math angle in degrees from a dial center to a pointer, used for rotary dragging. */
export function potPointerAngleDeg(clientX: number, clientY: number, centerX: number, centerY: number): number {
  return (Math.atan2(clientY - centerY, clientX - centerX) * 180) / Math.PI;
}

/** Shortest signed angular delta between two math angles in degrees (-180..180). */
export function potAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  if (!Number.isFinite(fromDeg) || !Number.isFinite(toDeg)) return 0;
  let delta = (toDeg - fromDeg) % 360;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  return delta;
}

/** Map accumulated clockwise pointer rotation to a pot value. */
export function potValueFromAngleDrag(startValue: unknown, accumulatedAngleDeg: number): number {
  const start = clampPotValue(startValue);
  if (!Number.isFinite(accumulatedAngleDeg)) return start;
  return clampPotValue(start + accumulatedAngleDeg / POT_DEG_PER_PERCENT);
}

/** Linear drag fallback (full travel across travelPx pixels). */
export function potValueFromLinearDrag(
  startValue: unknown,
  deltaPx: number,
  travelPx: number = POT_DRAG_TRAVEL_PX,
): number {
  const start = clampPotValue(startValue);
  if (!Number.isFinite(deltaPx) || !Number.isFinite(travelPx) || travelPx <= 0) return start;
  return clampPotValue(start + (deltaPx / travelPx) * POT_MAX);
}

/** One wheel notch: wheel up increases the value, wheel down decreases it. */
export function potWheelDelta(deltaY: number, shiftKey = false): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 0;
  const step = shiftKey ? POT_WHEEL_STEP * 5 : POT_WHEEL_STEP;
  return deltaY < 0 ? step : -step;
}

/** Relative keyboard adjustment for range-style controls. */
export function potKeyDelta(key: string, shiftKey = false): number | null {
  const step = shiftKey ? POT_PAGE_STEP : POT_KEY_STEP;
  switch (key) {
    case "ArrowLeft":
    case "ArrowDown":
      return -step;
    case "ArrowRight":
    case "ArrowUp":
      return step;
    case "PageDown":
      return -POT_PAGE_STEP;
    case "PageUp":
      return POT_PAGE_STEP;
    default:
      return null;
  }
}

/** Absolute keyboard targets for Home/End. */
export function potKeyAbsolute(key: string): number | null {
  if (key === "Home") return POT_MIN;
  if (key === "End") return POT_MAX;
  return null;
}

/** Pot value including an in-flight live drag override. */
export function effectivePotValue(
  component: Pick<CircuitComponent, "id" | "properties">,
  overrides?: PotValueOverrides,
): number {
  const override = overrides?.[component.id];
  return clampPotValue(override !== undefined ? override : component.properties?.value, POT_DEFAULT);
}

/** Return a project copy whose potentiometer values reflect live overrides. */
export function applyPotOverrides(project: CircuitProject, overrides?: PotValueOverrides): CircuitProject {
  if (!overrides) return project;
  let changed = false;
  const components = project.components.map((component) => {
    if (component.type !== "potentiometer") return component;
    const override = overrides[component.id];
    if (override === undefined) return component;
    const next = clampPotValue(override, clampPotValue(component.properties?.value, POT_DEFAULT));
    if (component.properties?.value === next) return component;
    changed = true;
    return { ...component, properties: { ...component.properties, value: next } };
  });
  return changed ? { ...project, components } : project;
}
