export const SERVO_MODEL_IDS = ["sg90", "mg996r", "generic"] as const;

export type ServoModelId = (typeof SERVO_MODEL_IDS)[number];

/**
 * Nominal starting specs for hobby servos. These are editable defaults, not
 * guarantees for a specific clone or batch. Electrical fields are included for
 * the later circuit/physics coupling phase.
 */
export interface ServoSpec {
  id: ServoModelId;
  label: string;
  maxTorqueNm: number;
  noLoadSpeedDegPerSec: number;
  nominalVoltageV: number;
  minVoltageV: number;
  maxVoltageV: number;
  noLoadCurrentA: number;
  holdingCurrentA: number;
  stallCurrentA: number;
}

export const SERVO_SPECS: Readonly<Record<ServoModelId, ServoSpec>> = Object.freeze({
  sg90: {
    id: "sg90",
    label: "SG90 micro servo",
    maxTorqueNm: 0.18,
    noLoadSpeedDegPerSec: 500,
    nominalVoltageV: 5,
    minVoltageV: 4.8,
    maxVoltageV: 6,
    noLoadCurrentA: 0.06,
    holdingCurrentA: 0.04,
    stallCurrentA: 0.65,
  },
  mg996r: {
    id: "mg996r",
    label: "MG996R metal-gear servo",
    maxTorqueNm: 0.92,
    noLoadSpeedDegPerSec: 360,
    nominalVoltageV: 5,
    minVoltageV: 4.8,
    maxVoltageV: 6.6,
    noLoadCurrentA: 0.1,
    holdingCurrentA: 0.08,
    stallCurrentA: 2.5,
  },
  generic: {
    id: "generic",
    label: "Generic hobby servo",
    maxTorqueNm: 1.5,
    noLoadSpeedDegPerSec: 360,
    nominalVoltageV: 5,
    minVoltageV: 4.5,
    maxVoltageV: 6,
    noLoadCurrentA: 0.08,
    holdingCurrentA: 0.06,
    stallCurrentA: 1.5,
  },
});

export interface ServoOverrides {
  maxTorqueNm?: number;
  maxSpeedDegPerSec?: number;
}

export interface EffectiveServoSpec extends ServoSpec {
  baseModel: ServoModelId;
  torqueOverridden: boolean;
  speedOverridden: boolean;
}

export function isServoModelId(value: unknown): value is ServoModelId {
  return typeof value === "string" && (SERVO_MODEL_IDS as readonly string[]).includes(value);
}

export function resolveServoSpec(
  model: ServoModelId = "generic",
  overrides: ServoOverrides = {},
): EffectiveServoSpec {
  const base = SERVO_SPECS[model] ?? SERVO_SPECS.generic;
  const torqueOverridden = overrides.maxTorqueNm !== undefined && Number.isFinite(overrides.maxTorqueNm);
  const speedOverridden = overrides.maxSpeedDegPerSec !== undefined && Number.isFinite(overrides.maxSpeedDegPerSec);
  return {
    ...base,
    maxTorqueNm: torqueOverridden ? Math.max(0, overrides.maxTorqueNm!) : base.maxTorqueNm,
    noLoadSpeedDegPerSec: speedOverridden ? Math.max(0, overrides.maxSpeedDegPerSec!) : base.noLoadSpeedDegPerSec,
    baseModel: base.id,
    torqueOverridden,
    speedOverridden,
  };
}
