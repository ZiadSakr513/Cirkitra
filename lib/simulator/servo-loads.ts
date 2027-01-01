/**
 * Electrical demand reported by the robotics layer for a servo component.
 * PowerRuntime uses currentA for the DC solve; DeviceRuntime publishes the
 * remaining fields as component-state readings and status.
 */
export interface ServoSupplyLoad {
  componentId: string;
  /** Current drawn from the servo's VCC/GND supply in amperes. */
  currentA: number;
  status?: string;
  stalled?: boolean;
  overCurrent?: boolean;
  brownout?: boolean;
  weakSupply?: boolean;
  availableTorqueNm?: number;
  /** Non-servo loads (for example a stepper driver carrier) draw from explicit supply pins. */
  supplyPin?: string;
  returnPin?: string;
}
