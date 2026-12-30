"use client";

import { useState } from "react";
import type { RobotPotentiometer } from "../lib/circuit/potentiometer.ts";
import { PotentiometerSlider } from "./potentiometer-knob";

const INPUTS_COLLAPSED_KEY = "cirkitra.robot-input-panel-collapsed.v1";

export interface RobotInputControlsProps {
  potentiometers: readonly RobotPotentiometer[];
  onPotentiometerInput: (componentId: string, value: number) => void;
  onPotentiometerCommit: (componentId: string, value: number) => void;
  onPotentiometerCancel?: (componentId: string) => void;
  onPotentiometerGestureStart?: () => void;
}

/**
 * Live potentiometer knobs rendered inside the 3D robot viewport so the arm can
 * be driven without opening the Inspector. Dragging a knob can auto-start the
 * simulation from the parent (RobotViewport/studio).
 */
export function RobotInputControls({
  potentiometers,
  onPotentiometerInput,
  onPotentiometerCommit,
  onPotentiometerCancel,
  onPotentiometerGestureStart,
}: RobotInputControlsProps) {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem(INPUTS_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  if (!potentiometers.length) return null;

  const toggleCollapsed = () => {
    setCollapsed((previous) => {
      const next = !previous;
      try {
        window.localStorage.setItem(INPUTS_COLLAPSED_KEY, next ? "1" : "0");
      } catch {
        // Collapse state is a convenience; the panel still works without storage.
      }
      return next;
    });
  };

  return (
    <div
      className={`robot-input-panel${collapsed ? " is-collapsed" : ""}`}
      aria-label="Potentiometer inputs"
      data-inputs-collapsed={collapsed ? "true" : "false"}
    >
      <button
        type="button"
        className="robot-joint-head robot-input-head"
        onClick={toggleCollapsed}
        aria-expanded={!collapsed}
        aria-controls="robot-input-list"
        title={collapsed ? "Show inputs" : "Minimize inputs"}
      >
        <strong>Inputs</strong>
        <span className="robot-joint-summary">{potentiometers.length} pot{potentiometers.length === 1 ? "" : "s"}</span>
        <span className="robot-joint-toggle" aria-hidden="true">{collapsed ? "+" : "−"}</span>
      </button>
      {!collapsed && (
        <div id="robot-input-list" className="robot-input-list">
          {potentiometers.map((pot) => (
            <PotentiometerSlider
              key={pot.id}
              value={pot.value}
              label={pot.label}
              onInput={(value) => onPotentiometerInput(pot.id, value)}
              onCommit={(value) => onPotentiometerCommit(pot.id, value)}
              onCancel={() => onPotentiometerCancel?.(pot.id)}
              onGestureStart={onPotentiometerGestureStart}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default RobotInputControls;
