/**
 * Curated CAD dimensions and hardware data used by deterministic CAD
 * generation. Values are millimetres unless marked otherwise.
 *
 * Never infer mounting geometry from prose; add a part here only after its
 * dimensions are verified against the datasheet or calipers.
 */
export interface ServoMountDimensions {
  model: "sg90" | "mg996r";
  label: string;
  /** Verification status for the catalog entry. */
  verified: boolean;
  bodyLengthMm: number;
  bodyWidthMm: number;
  bodyHeightMm: number;
  flangeLengthMm: number;
  flangeWidthMm: number;
  flangeThicknessMm: number;
  mountingHoleSpacingMm: number;
  mountingHoleDiameterMm: number;
  /** Drill diameter used for the mounting screw clearance hole. */
  mountingHoleClearanceMm: number;
  source: string;
}

export const CAD_CATALOG = {
  servos: {
    sg90: {
      model: "sg90",
      label: "SG90 micro servo",
      verified: true,
      bodyLengthMm: 22.8,
      bodyWidthMm: 12.2,
      bodyHeightMm: 22.5,
      flangeLengthMm: 32.2,
      flangeWidthMm: 12.2,
      flangeThicknessMm: 2.5,
      mountingHoleSpacingMm: 27.5,
      mountingHoleDiameterMm: 2,
      mountingHoleClearanceMm: 2.2,
      source: "Common SG90 datasheet dimensions; verify clone batch before production.",
    },
    mg996r: {
      model: "mg996r",
      label: "MG996R metal-gear servo",
      verified: false,
      bodyLengthMm: 40.7,
      bodyWidthMm: 19.7,
      bodyHeightMm: 42.9,
      flangeLengthMm: 54,
      flangeWidthMm: 20,
      flangeThicknessMm: 2.5,
      mountingHoleSpacingMm: 49.5,
      mountingHoleDiameterMm: 2.5,
      mountingHoleClearanceMm: 3.2,
      source: "Nominal MG996R dimensions; verify exact supplier drawing before fabrication.",
    },
  },
  fasteners: {
    m2: {
      label: "M2 screw",
      clearanceHoleMm: 2.2,
      headDiameterMm: 3.8,
      nutAcrossFlatsMm: 4,
    },
    m3: {
      label: "M3 screw",
      clearanceHoleMm: 3.4,
      headDiameterMm: 5.5,
      nutAcrossFlatsMm: 5.5,
    },
  },
  /** Default manufacturing clearances for supported processes. */
  processTolerance: {
    fdm: {
      holeCompensationMm: 0.15,
      minWallThicknessMm: 1.2,
    },
    laser: {
      kerfMm: 0.15,
      minWallThicknessMm: 1.0,
    },
  },
} as const;

export type CadCatalog = typeof CAD_CATALOG;
