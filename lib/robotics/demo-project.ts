import {
  ARDUINO_UNO_BOARD,
  CIRCUIT_PROJECT_SCHEMA_VERSION,
  type CircuitConnection,
  type CircuitProject,
} from "../circuit/types.ts";
import { ARM_3DOF } from "./fixtures.ts";

export const ROBOTICS_ARM_DEMO_SKETCH = `#include <Servo.h>
Servo waistServo;
Servo shoulderServo;
Servo elbowServo;

void setup() {
  waistServo.attach(9);
  shoulderServo.attach(10);
  elbowServo.attach(11);
  pinMode(A0, INPUT);
  pinMode(A1, INPUT);
  pinMode(A2, INPUT);
}

void loop() {
  int waistValue = analogRead(A0);
  int shoulderValue = analogRead(A1);
  int elbowValue = analogRead(A2);
  waistServo.write(map(waistValue, 0, 1023, 0, 180));
  shoulderServo.write(map(shoulderValue, 0, 1023, 0, 180));
  elbowServo.write(map(elbowValue, 0, 1023, 0, 180));
  delay(20);
}
`;

function wire(
  id: string,
  from: { componentId: string; pin: string },
  to: { componentId: string; pin: string },
  color: string,
): CircuitConnection {
  return { id, from, to, color };
}

/**
 * A complete Phase 5 demo project: a 3-DOF arm with three servos bound to
 * `servo_waist` / `servo_shoulder` / `servo_elbow`, driven by three
 * potentiometers on A0..A2. At the default 50% pot positions the sketch
 * command of 90° maps to the arm's home pose.
 */
export function createRoboticsArmDemoProject(): CircuitProject {
  return {
    schemaVersion: CIRCUIT_PROJECT_SCHEMA_VERSION,
    id: "robotics-arm-demo",
    name: "3-DOF Robot Arm with Potentiometers",
    description:
      "Arduino Uno reads three potentiometers on A0–A2 and drives three servos on D9–D11, controlling the 3-DOF robot arm in 3D.",
    board: ARDUINO_UNO_BOARD,
    components: [
      { id: "uno", type: "arduino-uno", label: "Arduino Uno", x: 60, y: 160, properties: { clockHz: 16_000_000 } },
      { id: "supply", type: "dc-supply", label: "5 V servo supply", x: 420, y: 500, properties: { voltage: 5, enabled: true } },
      { id: "gnd", type: "ground", label: "Common ground", x: 40, y: 600, properties: {} },
      { id: "pot_waist", type: "potentiometer", label: "Waist pot", x: 400, y: 40, properties: { value: 50, resistance: 10_000 } },
      { id: "pot_shoulder", type: "potentiometer", label: "Shoulder pot", x: 400, y: 180, properties: { value: 50, resistance: 10_000 } },
      { id: "pot_elbow", type: "potentiometer", label: "Elbow pot", x: 400, y: 320, properties: { value: 50, resistance: 10_000 } },
      { id: "servo_waist", type: "sg90-servo", label: "Waist servo", x: 600, y: 20, properties: { angle: 90 } },
      { id: "servo_shoulder", type: "mg996r-servo", label: "Shoulder servo", x: 600, y: 200, properties: { angle: 90 } },
      { id: "servo_elbow", type: "mg996r-servo", label: "Elbow servo", x: 600, y: 380, properties: { angle: 90 } },
    ],
    connections: [
      wire("wire-pot-waist-vcc", { componentId: "pot_waist", pin: "VCC" }, { componentId: "uno", pin: "5V" }, "#f59e0b"),
      wire("wire-pot-waist-gnd", { componentId: "pot_waist", pin: "GND" }, { componentId: "uno", pin: "GND" }, "#334155"),
      wire("wire-pot-waist-sig", { componentId: "pot_waist", pin: "SIG" }, { componentId: "uno", pin: "A0" }, "#f59e0b"),
      wire("wire-pot-shoulder-vcc", { componentId: "pot_shoulder", pin: "VCC" }, { componentId: "uno", pin: "5V" }, "#f59e0b"),
      wire("wire-pot-shoulder-gnd", { componentId: "pot_shoulder", pin: "GND" }, { componentId: "uno", pin: "GND2" }, "#334155"),
      wire("wire-pot-shoulder-sig", { componentId: "pot_shoulder", pin: "SIG" }, { componentId: "uno", pin: "A1" }, "#f59e0b"),
      wire("wire-pot-elbow-vcc", { componentId: "pot_elbow", pin: "VCC" }, { componentId: "uno", pin: "5V" }, "#f59e0b"),
      wire("wire-pot-elbow-gnd", { componentId: "pot_elbow", pin: "GND" }, { componentId: "gnd", pin: "GND" }, "#334155"),
      wire("wire-pot-elbow-sig", { componentId: "pot_elbow", pin: "SIG" }, { componentId: "uno", pin: "A2" }, "#f59e0b"),
      wire("wire-ground-uno", { componentId: "gnd", pin: "GND" }, { componentId: "uno", pin: "GND3" }, "#334155"),
      wire("wire-supply-ground", { componentId: "supply", pin: "-" }, { componentId: "gnd", pin: "GND" }, "#334155"),
      wire("wire-servo-waist-vcc", { componentId: "servo_waist", pin: "VCC" }, { componentId: "supply", pin: "+" }, "#ff6b6b"),
      wire("wire-servo-waist-gnd", { componentId: "servo_waist", pin: "GND" }, { componentId: "supply", pin: "-" }, "#334155"),
      wire("wire-servo-waist-sig", { componentId: "servo_waist", pin: "SIG" }, { componentId: "uno", pin: "D9" }, "#ffb547"),
      wire("wire-servo-shoulder-vcc", { componentId: "servo_shoulder", pin: "VCC" }, { componentId: "supply", pin: "+" }, "#ff6b6b"),
      wire("wire-servo-shoulder-gnd", { componentId: "servo_shoulder", pin: "GND" }, { componentId: "supply", pin: "-" }, "#334155"),
      wire("wire-servo-shoulder-sig", { componentId: "servo_shoulder", pin: "SIG" }, { componentId: "uno", pin: "D10" }, "#ffb547"),
      wire("wire-servo-elbow-vcc", { componentId: "servo_elbow", pin: "VCC" }, { componentId: "supply", pin: "+" }, "#ff6b6b"),
      wire("wire-servo-elbow-gnd", { componentId: "servo_elbow", pin: "GND" }, { componentId: "supply", pin: "-" }, "#334155"),
      wire("wire-servo-elbow-sig", { componentId: "servo_elbow", pin: "SIG" }, { componentId: "uno", pin: "D11" }, "#ffb547"),
    ],
    code: ROBOTICS_ARM_DEMO_SKETCH,
    robotics: structuredClone(ARM_3DOF),
  };
}
