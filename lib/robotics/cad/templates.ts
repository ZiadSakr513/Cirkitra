import {
  box,
  cut,
  cylinder,
  exportSTEPConfigured,
  exportSTL,
  measureVolumeProps,
  unwrap,
} from "brepjs/quick";

import { CAD_CATALOG } from "./catalog.ts";
import { MATERIALS, type MaterialId } from "../materials.ts";

export interface ServoMountPlateSpec {
  servoModel: "sg90" | "mg996r";
  widthMm?: number;
  depthMm?: number;
  thicknessMm?: number;
  holeClearanceMm?: number;
  material?: MaterialId;
}

export interface ServoMountPlateResult {
  name: string;
  servoModel: "sg90" | "mg996r";
  widthMm: number;
  depthMm: number;
  thicknessMm: number;
  holeSpacingMm: number;
  holeDiameterMm: number;
  holeCount: number;
  material: MaterialId;
  volumeMm3: number;
  massKg: number;
  centerOfMassMm: [number, number, number];
  stepText: string;
  stepBytes: number;
  stlBytes: Uint8Array;
}

function positiveFinite(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} must be a positive finite number.`);
  return value;
}

/**
 * Generate a real B-rep servo mounting plate with two clearance holes at the
 * servo's catalog mounting-ear spacing. This is the Phase 1 reference part for
 * testing CAD geometry, export, and mass properties.
 */
export async function buildServoMountPlate(spec: ServoMountPlateSpec): Promise<ServoMountPlateResult> {
  const servo = CAD_CATALOG.servos[spec.servoModel];
  if (!servo) throw new Error(`Unsupported servo model "${spec.servoModel}".`);
  const mountingClearance = spec.holeClearanceMm ?? servo.mountingHoleClearanceMm;
  const holeDiameterMm = positiveFinite(mountingClearance, "holeClearanceMm");
  const holeSpacingMm = positiveFinite(servo.mountingHoleSpacingMm, "mountingHoleSpacingMm");
  const widthMm = positiveFinite(spec.widthMm ?? servo.flangeLengthMm + 6, "widthMm");
  const depthMm = positiveFinite(spec.depthMm ?? servo.flangeWidthMm + 4, "depthMm");
  const thicknessMm = positiveFinite(spec.thicknessMm ?? 3, "thicknessMm");
  const material = spec.material ?? "plastic";
  if (!(material in MATERIALS)) throw new Error(`Unsupported material "${material}".`);
  if (widthMm <= holeSpacingMm + holeDiameterMm + 2) {
    throw new Error(`widthMm ${widthMm} is too small for ${holeSpacingMm} mm hole spacing with edge clearance.`);
  }
  if (depthMm <= holeDiameterMm + 2) {
    throw new Error(`depthMm ${depthMm} is too small for ${holeDiameterMm} mm holes with edge clearance.`);
  }

  const plate = box(widthMm, depthMm, thicknessMm, { centered: true });
  const holeA = cylinder(holeDiameterMm / 2, thicknessMm + 4, {
    at: [-holeSpacingMm / 2, 0, -thicknessMm / 2 - 2],
    axis: [0, 0, 1],
  });
  const holeB = cylinder(holeDiameterMm / 2, thicknessMm + 4, {
    at: [holeSpacingMm / 2, 0, -thicknessMm / 2 - 2],
    axis: [0, 0, 1],
  });
  const withHoleA = unwrap(cut(plate, holeA));
  const shaped = unwrap(cut(withHoleA, holeB));

  const props = unwrap(measureVolumeProps(shaped));
  const volumeMm3 = props.volume;
  const massKg = (volumeMm3 * 1e-9) * MATERIALS[material].densityKgM3;
  const stepText = unwrap(exportSTEPConfigured(
    [{ shape: shaped, name: `servo_mount_${spec.servoModel}` }],
    { unit: "mm", modelUnit: "mm" },
  ));
  const stlBlob = unwrap(exportSTL(shaped, { binary: true }));
  const stlBytes = new Uint8Array(await stlBlob.arrayBuffer());

  return {
    name: `servo_mount_${spec.servoModel}`,
    servoModel: spec.servoModel,
    widthMm,
    depthMm,
    thicknessMm,
    holeSpacingMm,
    holeDiameterMm,
    holeCount: 2,
    material,
    volumeMm3,
    massKg,
    centerOfMassMm: [props.centerOfMass[0], props.centerOfMass[1], props.centerOfMass[2]],
    stepText,
    stepBytes: stepText.length,
    stlBytes,
  };
}

export interface LinkBeamSpec {
  lengthMm: number;
  widthMm?: number;
  thicknessMm?: number;
  boreDiameterMm?: number;
  boreInsetMm?: number;
  lighteningSlot?: boolean;
  material?: MaterialId;
}

export interface LinkBeamResult {
  name: string;
  lengthMm: number;
  widthMm: number;
  thicknessMm: number;
  material: MaterialId;
  volumeMm3: number;
  massKg: number;
  centerOfMassMm: [number, number, number];
  stepText: string;
  stlBytes: Uint8Array;
}

/** Parametric robot link with end bores and an optional lightening slot. */
export async function buildLinkBeam(spec: LinkBeamSpec): Promise<LinkBeamResult> {
  const lengthMm = positiveFinite(spec.lengthMm, "lengthMm");
  const widthMm = positiveFinite(spec.widthMm ?? 12, "widthMm");
  const thicknessMm = positiveFinite(spec.thicknessMm ?? 4, "thicknessMm");
  const boreDiameterMm = positiveFinite(spec.boreDiameterMm ?? 4.4, "boreDiameterMm");
  const boreInsetMm = positiveFinite(spec.boreInsetMm ?? Math.min(8, lengthMm * 0.15), "boreInsetMm");
  const material = spec.material ?? "aluminum";
  if (!(material in MATERIALS)) throw new Error(`Unsupported material "${material}".`);
  if (boreInsetMm * 2 >= lengthMm) throw new Error("boreInsetMm leaves no material between end bores.");
  if (widthMm <= boreDiameterMm + 1) throw new Error("widthMm is too narrow for the end bores.");

  let shape = box(lengthMm, widthMm, thicknessMm, { centered: true });
  for (const sign of [-1, 1] as const) {
    const bore = cylinder(boreDiameterMm / 2, thicknessMm + 4, {
      at: [sign * (lengthMm / 2 - boreInsetMm), 0, -thicknessMm / 2 - 2],
      axis: [0, 0, 1],
    });
    shape = unwrap(cut(shape, bore));
  }
  if (spec.lighteningSlot !== false) {
    const slotLength = Math.max(4, lengthMm - boreInsetMm * 4);
    const slotWidth = Math.max(2, widthMm * 0.4);
    if (slotLength > 2 && slotWidth < widthMm) {
      const slot = box(slotLength, slotWidth, thicknessMm + 4, { centered: true });
      shape = unwrap(cut(shape, slot));
    }
  }

  const props = unwrap(measureVolumeProps(shape));
  const volumeMm3 = props.volume;
  const massKg = (volumeMm3 * 1e-9) * MATERIALS[material].densityKgM3;
  const stepText = unwrap(exportSTEPConfigured(
    [{ shape, name: "link_beam" }],
    { unit: "mm", modelUnit: "mm" },
  ));
  const stlBlob = unwrap(exportSTL(shape, { binary: true }));
  const stlBytes = new Uint8Array(await stlBlob.arrayBuffer());

  return {
    name: "link_beam",
    lengthMm,
    widthMm,
    thicknessMm,
    material,
    volumeMm3,
    massKg,
    centerOfMassMm: [props.centerOfMass[0], props.centerOfMass[1], props.centerOfMass[2]],
    stepText,
    stlBytes,
  };
}
