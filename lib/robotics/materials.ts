export const MATERIAL_IDS = [
  "aluminum",
  "plastic",
  "acrylic",
  "brass",
  "steel",
  "rubber",
] as const;

export type MaterialId = (typeof MATERIAL_IDS)[number];

export interface MaterialSpec {
  id: MaterialId;
  label: string;
  /** Nominal density in kg/m^3. */
  densityKgM3: number;
  /** Nominal sliding friction coefficient. */
  friction: number;
  /** Nominal restitution (reserved for future contact tuning; stored with physical defaults). */
  restitution: number;
}

export const MATERIALS: Readonly<Record<MaterialId, MaterialSpec>> = Object.freeze({
  aluminum: { id: "aluminum", label: "Aluminum", densityKgM3: 2700, friction: 0.6, restitution: 0.2 },
  plastic: { id: "plastic", label: "Plastic", densityKgM3: 1150, friction: 0.4, restitution: 0.35 },
  acrylic: { id: "acrylic", label: "Acrylic", densityKgM3: 1190, friction: 0.45, restitution: 0.25 },
  brass: { id: "brass", label: "Brass", densityKgM3: 8500, friction: 0.35, restitution: 0.2 },
  steel: { id: "steel", label: "Steel", densityKgM3: 7850, friction: 0.5, restitution: 0.25 },
  rubber: { id: "rubber", label: "Rubber", densityKgM3: 1100, friction: 0.95, restitution: 0.65 },
});

export function isMaterialId(value: unknown): value is MaterialId {
  return typeof value === "string" && (MATERIAL_IDS as readonly string[]).includes(value);
}
