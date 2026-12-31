"use client";

import { memo, useEffect, useRef } from "react";

import {
  POT_DEFAULT,
  POT_MAX,
  POT_MIN,
  clampPotValue,
  potKeyAbsolute,
  potKeyDelta,
  potWheelDelta,
  setPotValue,
} from "../lib/circuit/potentiometer.ts";

export const ROBOT_POT_INPUTS_STORAGE_KEY = "cirkitra.robot-pot-inputs-collapsed.v1";

export interface RobotPotentiometerItem {
  id: string;
  label: string;
  value: number;
}

export interface RobotPotInputHandlers {
  /** Start a gesture (and auto-start an idle simulation); returns the original value. */
  begin: (componentId: string) => number | null;
  update: (componentId: string, value: number) => void;
  commit: (componentId: string) => void;
  cancel: (componentId: string) => void;
}

interface PotGesture {
  originalValue: number;
  value: number;
  pointerActive: boolean;
  keyboardActive: boolean;
  wheelTimer: number | null;
}

function RobotPotInputRow({
  pot,
  handlers,
}: {
  pot: RobotPotentiometerItem;
  handlers: RobotPotInputHandlers;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const badgeRef = useRef<HTMLOutputElement | null>(null);
  const gestureRef = useRef<PotGesture | null>(null);
  const potRef = useRef(pot);
  const handlersRef = useRef(handlers);

  useEffect(() => {
    potRef.current = pot;
    handlersRef.current = handlers;
  });

  const applyDisplayValue = (value: unknown) => {
    const next = clampPotValue(value);
    if (inputRef.current) inputRef.current.value = String(next);
    if (badgeRef.current) badgeRef.current.setAttribute("data-value", `${next}%`);
    return next;
  };

  const clearWheelTimer = (gesture: PotGesture) => {
    if (gesture.wheelTimer !== null) {
      window.clearTimeout(gesture.wheelTimer);
      gesture.wheelTimer = null;
    }
  };

  const beginGesture = (): PotGesture => {
    if (gestureRef.current) return gestureRef.current;
    const currentPot = potRef.current;
    const begun = handlersRef.current.begin(currentPot.id);
    const originalValue = clampPotValue(begun ?? currentPot.value, currentPot.value);
    const gesture: PotGesture = {
      originalValue,
      value: originalValue,
      pointerActive: false,
      keyboardActive: false,
      wheelTimer: null,
    };
    gestureRef.current = gesture;
    return gesture;
  };

  const cancelGesture = () => {
    const gesture = gestureRef.current;
    if (!gesture) return;
    clearWheelTimer(gesture);
    gestureRef.current = null;
    applyDisplayValue(gesture.originalValue);
    handlersRef.current.cancel(potRef.current.id);
  };

  const commitGesture = (potId: string) => {
    const gesture = gestureRef.current;
    if (!gesture) return;
    clearWheelTimer(gesture);
    gestureRef.current = null;
    handlersRef.current.commit(potId);
  };

  // Keep the uncontrolled slider in sync with committed project values when
  // the user is not mid-gesture (undo, inspector edits, AI edits, etc.).
  useEffect(() => {
    if (gestureRef.current) return;
    applyDisplayValue(pot.value);
  }, [pot.value]);

  // Cancel an in-flight gesture if the overlay unmounts (view switch).
  useEffect(() => {
    return () => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      clearWheelTimer(gesture);
      gestureRef.current = null;
      handlersRef.current.cancel(potRef.current.id);
    };
  }, []);

  // Native non-passive wheel listener so the overlay owns the wheel instead of
  // scrolling the page or zooming a canvas.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const handleWheel = (event: WheelEvent) => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      event.stopPropagation();
      const gesture = beginGesture();
      if (gesture.pointerActive || gesture.keyboardActive) return;
      const current = clampPotValue(input.value, potRef.current.value);
      const delta = potWheelDelta(event.deltaY, event.shiftKey);
      const next = setPotValue(current, current + delta);
      if (next === current) return;
      applyDisplayValue(next);
      gesture.value = next;
      handlersRef.current.update(potRef.current.id, next);
      clearWheelTimer(gesture);
      gesture.wheelTimer = window.setTimeout(() => {
        const active = gestureRef.current;
        if (!active) return;
        active.wheelTimer = null;
        if (!active.pointerActive && !active.keyboardActive) {
          gestureRef.current = null;
          handlersRef.current.commit(potRef.current.id);
        }
      }, 260);
    };
    input.addEventListener("wheel", handleWheel, { passive: false });
    return () => input.removeEventListener("wheel", handleWheel);
    // beginGesture/applyDisplayValue only use refs and stable DOM nodes.
  }, []);

  const endPointerGesture = () => {
    const gesture = gestureRef.current;
    if (!gesture) return;
    gesture.pointerActive = false;
    if (!gesture.keyboardActive && gesture.wheelTimer === null) {
      commitGesture(potRef.current.id);
    }
  };

  return (
    <label className="robot-pot-row" data-pot-row={pot.id}>
      <span className="robot-pot-row-head">
        <span>{pot.label}</span>
        <output ref={badgeRef} className="robot-pot-value" data-pot-value={pot.id} data-value={`${pot.value}%`} />
      </span>
      <input
        ref={inputRef}
        type="range"
        min={POT_MIN}
        max={POT_MAX}
        step={1}
        defaultValue={pot.value}
        aria-label={`${pot.label} potentiometer`}
        data-pot-input={pot.id}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          const gesture = beginGesture();
          gesture.pointerActive = true;
          event.currentTarget.focus({ preventScroll: true });
        }}
        onChange={(event) => {
          const input = event.currentTarget;
          let gesture = gestureRef.current;
          if (!gesture) {
            gesture = beginGesture();
            const value = applyDisplayValue(input.value);
            gesture.value = value;
            handlersRef.current.update(potRef.current.id, value);
            commitGesture(potRef.current.id);
            return;
          }
          const value = applyDisplayValue(input.value);
          if (value === gesture.value) return;
          gesture.value = value;
          handlersRef.current.update(potRef.current.id, value);
        }}
        onPointerUp={endPointerGesture}
        onPointerCancel={() => {
          cancelGesture();
        }}
        onBlur={() => {
          if (gestureRef.current) commitGesture(potRef.current.id);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            if (gestureRef.current) {
              event.preventDefault();
              event.stopPropagation();
              cancelGesture();
            }
            return;
          }
          const absolute = potKeyAbsolute(event.key);
          const delta = potKeyDelta(event.key, event.shiftKey);
          if (absolute === null && delta === null) return;
          event.preventDefault();
          const gesture = beginGesture();
          const input = event.currentTarget;
          const current = clampPotValue(input.value, potRef.current.value);
          const next = applyDisplayValue(absolute !== null ? absolute : setPotValue(current, current + delta!));
          gesture.keyboardActive = true;
          gesture.value = next;
          handlersRef.current.update(potRef.current.id, next);
        }}
        onKeyUp={(event) => {
          if (potKeyAbsolute(event.key) === null && potKeyDelta(event.key, event.shiftKey) === null) return;
          const gesture = gestureRef.current;
          if (!gesture || !gesture.keyboardActive) return;
          gesture.keyboardActive = false;
          if (!gesture.pointerActive && gesture.wheelTimer === null) commitGesture(potRef.current.id);
        }}
        onDoubleClick={(event) => {
          event.preventDefault();
          const gesture = beginGesture();
          clearWheelTimer(gesture);
          gesture.value = applyDisplayValue(POT_DEFAULT);
          handlersRef.current.update(potRef.current.id, gesture.value);
          commitGesture(potRef.current.id);
        }}
      />
    </label>
  );
}

export const RobotPotInputs = memo(function RobotPotInputs({
  pots,
  handlers,
  collapsed,
  onToggle,
}: {
  pots: readonly RobotPotentiometerItem[];
  handlers: RobotPotInputHandlers;
  collapsed: boolean;
  onToggle: () => void;
}) {
  if (pots.length === 0) return null;
  return (
    <div
      className={`robot-inputs-panel${collapsed ? " is-collapsed" : ""}`}
      aria-label="Potentiometer inputs"
      data-pot-inputs-panel
      data-inputs-collapsed={collapsed ? "true" : "false"}
    >
      <button
        type="button"
        className="robot-joint-head robot-inputs-head"
        onClick={onToggle}
        aria-expanded={!collapsed}
        aria-controls="robot-pot-inputs"
        title={collapsed ? "Show potentiometer inputs" : "Minimize potentiometer inputs"}
      >
        <strong>Inputs</strong>
        <span className="robot-joint-summary">
          {pots.length} pot{pots.length === 1 ? "" : "s"}
        </span>
        <span className="robot-joint-toggle" aria-hidden="true">{collapsed ? "+" : "−"}</span>
      </button>
      {!collapsed && (
        <div id="robot-pot-inputs" className="robot-pot-list">
          {pots.map((pot) => (
            <RobotPotInputRow key={pot.id} pot={pot} handlers={handlers} />
          ))}
        </div>
      )}
    </div>
  );
});
