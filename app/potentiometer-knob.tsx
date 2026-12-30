"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ChangeEvent as ReactChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  clampPotValue,
  dragPotValue,
  POT_DEFAULT,
  POT_FINE_STEP,
  POT_MAX,
  POT_MIN,
  POT_PAGE_STEP,
  POT_STEP,
  stepPotValue,
} from "../lib/circuit/potentiometer.ts";

const STEP_COMMIT_DELAY_MS = 320;

/**
 * Transparent, accessible drag surface placed over the schematic potentiometer
 * dial. Drag up/down (Shift = fine), wheel ±1% (Shift = 5%), arrow keys,
 * double-click resets to 50%, Escape cancels a drag.
 */
export interface PotentiometerKnobProps {
  value: number;
  label: string;
  onInput: (value: number) => void;
  onCommit: (value: number) => void;
  onCancel?: () => void;
  onGestureStart?: () => void;
  /** Optional selection hook so the pot stays the selected component while its dial is adjusted. */
  onInteractStart?: () => void;
}

export function PotentiometerKnob({
  value,
  label,
  onInput,
  onCommit,
  onCancel,
  onGestureStart,
  onInteractStart,
}: PotentiometerKnobProps) {
  const clamped = clampPotValue(value);
  const valueRef = useRef(clamped);
  const callbacksRef = useRef({ onInput, onCommit, onCancel, onGestureStart, onInteractStart });
  useEffect(() => {
    valueRef.current = clamped;
  }, [clamped]);
  useEffect(() => {
    callbacksRef.current = { onInput, onCommit, onCancel, onGestureStart, onInteractStart };
  });

  const sliderRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; startY: number; startValue: number; lastValue: number } | null>(null);
  const commitTimerRef = useRef<number | null>(null);
  const pendingCommitRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [displayValue, setDisplayValue] = useState(clamped);

  useEffect(() => {
    if (!dragRef.current && pendingCommitRef.current === null) setDisplayValue(clamped);
  }, [clamped]);

  /** Update the schematic symbol dial directly so live dragging does not need a Studio re-render. */
  const updateDialPreview = useCallback((value: number) => {
    const root = sliderRef.current?.closest(".circuit-node");
    const dial = root?.querySelector<HTMLElement>(".schematic-symbol--potentiometer");
    dial?.style.setProperty("--symbol-pot-value", `${clampPotValue(value)}%`);
  }, []);

  const flushPendingCommit = useCallback(() => {
    if (commitTimerRef.current !== null) {
      window.clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
    const pending = pendingCommitRef.current;
    pendingCommitRef.current = null;
    if (pending !== null) callbacksRef.current.onCommit(pending);
  }, []);

  const scheduleCommit = useCallback((next: number) => {
    pendingCommitRef.current = next;
    if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current);
    commitTimerRef.current = window.setTimeout(() => {
      commitTimerRef.current = null;
      const pending = pendingCommitRef.current;
      pendingCommitRef.current = null;
      if (pending !== null) callbacksRef.current.onCommit(pending);
    }, STEP_COMMIT_DELAY_MS);
  }, []);

  const applyStep = useCallback((requested: number) => {
    const next = clampPotValue(requested);
    if (next === valueRef.current) return;
    callbacksRef.current.onGestureStart?.();
    callbacksRef.current.onInput(next);
    valueRef.current = next;
    setDisplayValue(next);
    updateDialPreview(next);
    scheduleCommit(next);
  }, [scheduleCommit, updateDialPreview]);

  const cancelActiveDrag = useCallback(() => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    valueRef.current = drag.startValue;
    setDragging(false);
    setDisplayValue(drag.startValue);
    updateDialPreview(drag.startValue);
    if (drag.lastValue !== drag.startValue) callbacksRef.current.onInput(drag.startValue);
    callbacksRef.current.onCancel?.();
  }, [updateDialPreview]);

  useEffect(() => {
    const element = sliderRef.current;
    if (!element) return;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const direction = event.deltaY < 0 ? 1 : event.deltaY > 0 ? -1 : 0;
      if (!direction) return;
      const step = event.shiftKey ? POT_FINE_STEP : POT_STEP;
      applyStep(stepPotValue(valueRef.current, direction * step));
    };
    element.addEventListener("wheel", handleWheel, { passive: false });
    return () => element.removeEventListener("wheel", handleWheel);
  }, [applyStep]);

  useEffect(() => {
    if (!dragging) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancelActiveDrag();
    };
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [dragging, cancelActiveDrag]);

  useEffect(() => () => {
    const drag = dragRef.current;
    if (drag) {
      dragRef.current = null;
      if (drag.lastValue !== drag.startValue) callbacksRef.current.onCommit(drag.lastValue);
    }
    flushPendingCommit();
  }, [flushPendingCommit]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    flushPendingCommit();
    event.preventDefault();
    event.stopPropagation();
    callbacksRef.current.onInteractStart?.();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is an enhancement; dragging still works when unavailable.
    }
    const startValue = valueRef.current;
    dragRef.current = { pointerId: event.pointerId, startY: event.clientY, startValue, lastValue: startValue };
    callbacksRef.current.onGestureStart?.();
    setDragging(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const next = dragPotValue(drag.startValue, drag.startY, event.clientY, event.shiftKey);
    if (next === drag.lastValue) return;
    drag.lastValue = next;
    valueRef.current = next;
    callbacksRef.current.onInput(next);
    setDisplayValue(next);
    updateDialPreview(next);
  };

  const finishDrag = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.stopPropagation();
    dragRef.current = null;
    setDragging(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Capture may already be released (e.g. pointercancel).
    }
    if (cancelled) {
      if (drag.lastValue !== drag.startValue) callbacksRef.current.onInput(drag.startValue);
      valueRef.current = drag.startValue;
      setDisplayValue(drag.startValue);
      updateDialPreview(drag.startValue);
      callbacksRef.current.onCancel?.();
    } else if (drag.lastValue !== drag.startValue) {
      callbacksRef.current.onCommit(drag.lastValue);
    }
  };

  const handleDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    flushPendingCommit();
    if (valueRef.current === POT_DEFAULT) return;
    callbacksRef.current.onGestureStart?.();
    callbacksRef.current.onInput(POT_DEFAULT);
    valueRef.current = POT_DEFAULT;
    setDisplayValue(POT_DEFAULT);
    updateDialPreview(POT_DEFAULT);
    callbacksRef.current.onCommit(POT_DEFAULT);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      if (dragRef.current) {
        event.preventDefault();
        event.stopPropagation();
        cancelActiveDrag();
      }
      return;
    }
    let next: number | null = null;
    switch (event.key) {
      case "ArrowUp":
      case "ArrowRight":
        next = stepPotValue(valueRef.current, event.shiftKey ? POT_FINE_STEP : POT_STEP);
        break;
      case "ArrowDown":
      case "ArrowLeft":
        next = stepPotValue(valueRef.current, event.shiftKey ? -POT_FINE_STEP : -POT_STEP);
        break;
      case "PageUp":
        next = stepPotValue(valueRef.current, POT_PAGE_STEP);
        break;
      case "PageDown":
        next = stepPotValue(valueRef.current, -POT_PAGE_STEP);
        break;
      case "Home":
        next = POT_MIN;
        break;
      case "End":
        next = POT_MAX;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (next !== null) applyStep(next);
  };

  return (
    <div
      ref={sliderRef}
      role="slider"
      tabIndex={0}
      aria-label={`${label} position`}
      aria-orientation="vertical"
      aria-valuemin={POT_MIN}
      aria-valuemax={POT_MAX}
      aria-valuenow={displayValue}
      aria-valuetext={`${displayValue}%`}
      title="Drag up/down to adjust · Shift for fine · Scroll ±1% · Double-click resets to 50%"
      className={`pot-knob-surface schematic-pot-knob${dragging ? " is-dragging" : ""}`}
      data-pot-knob="schematic"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(event) => finishDrag(event, false)}
      onPointerCancel={(event) => finishDrag(event, true)}
      onLostPointerCapture={(event) => finishDrag(event, false)}
      onDoubleClick={handleDoubleClick}
      onKeyDown={handleKeyDown}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <span className="schematic-pot-badge" aria-hidden="true">{displayValue}%</span>
    </div>
  );
}

export interface PotentiometerSliderProps {
  value: number;
  label: string;
  onInput: (value: number) => void;
  onCommit: (value: number) => void;
  onCancel?: () => void;
  onGestureStart?: () => void;
}

/**
 * Horizontal slider used in the 3D robot Inputs overlay. Built on a native
 * range input for reliable pointer/touch/keyboard behaviour, with live preview
 * updates during a drag and one debounced history commit per gesture.
 */
export function PotentiometerSlider({
  value,
  label,
  onInput,
  onCommit,
  onCancel,
  onGestureStart,
}: PotentiometerSliderProps) {
  const clamped = clampPotValue(value);
  const valueRef = useRef(clamped);
  const callbacksRef = useRef({ onInput, onCommit, onCancel, onGestureStart });
  useEffect(() => {
    valueRef.current = clamped;
  }, [clamped]);
  useEffect(() => {
    callbacksRef.current = { onInput, onCommit, onCancel, onGestureStart };
  });

  const inputRef = useRef<HTMLInputElement | null>(null);
  const pointerActiveRef = useRef(false);
  const startValueRef = useRef(clamped);
  const commitTimerRef = useRef<number | null>(null);
  const pendingCommitRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [displayValue, setDisplayValue] = useState(clamped);

  useEffect(() => {
    if (!pointerActiveRef.current && pendingCommitRef.current === null) setDisplayValue(clamped);
  }, [clamped]);

  const flushPendingCommit = useCallback(() => {
    if (commitTimerRef.current !== null) {
      window.clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
    const pending = pendingCommitRef.current;
    pendingCommitRef.current = null;
    if (pending !== null) callbacksRef.current.onCommit(pending);
  }, []);

  const scheduleCommit = useCallback((next: number) => {
    pendingCommitRef.current = next;
    if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current);
    commitTimerRef.current = window.setTimeout(() => {
      commitTimerRef.current = null;
      const pending = pendingCommitRef.current;
      pendingCommitRef.current = null;
      if (pending !== null) callbacksRef.current.onCommit(pending);
    }, STEP_COMMIT_DELAY_MS);
  }, []);

  const emitPreview = useCallback((requested: number) => {
    const next = clampPotValue(requested);
    if (next === valueRef.current) return;
    callbacksRef.current.onGestureStart?.();
    callbacksRef.current.onInput(next);
    valueRef.current = next;
    setDisplayValue(next);
  }, []);

  const applyStep = useCallback((requested: number) => {
    const next = clampPotValue(requested);
    if (next === valueRef.current) return;
    callbacksRef.current.onGestureStart?.();
    callbacksRef.current.onInput(next);
    valueRef.current = next;
    setDisplayValue(next);
    scheduleCommit(next);
  }, [scheduleCommit]);

  const cancelPointerGesture = useCallback(() => {
    if (!pointerActiveRef.current) return;
    pointerActiveRef.current = false;
    setDragging(false);
    pendingCommitRef.current = null;
    const start = startValueRef.current;
    if (valueRef.current !== start) {
      valueRef.current = start;
      callbacksRef.current.onInput(start);
    }
    setDisplayValue(start);
    callbacksRef.current.onCancel?.();
  }, []);

  useEffect(() => {
    const element = inputRef.current;
    if (!element) return;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (pointerActiveRef.current) return;
      const direction = event.deltaY < 0 ? 1 : event.deltaY > 0 ? -1 : 0;
      if (!direction) return;
      const step = event.shiftKey ? POT_FINE_STEP : POT_STEP;
      applyStep(stepPotValue(valueRef.current, direction * step));
    };
    element.addEventListener("wheel", handleWheel, { passive: false });
    return () => element.removeEventListener("wheel", handleWheel);
  }, [applyStep]);

  useEffect(() => {
    if (!dragging) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancelPointerGesture();
    };
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [dragging, cancelPointerGesture]);

  useEffect(() => () => {
    if (pointerActiveRef.current) {
      pointerActiveRef.current = false;
      callbacksRef.current.onCommit(valueRef.current);
    }
    flushPendingCommit();
  }, [flushPendingCommit]);

  const handleChange = (event: ReactChangeEvent<HTMLInputElement>) => {
    const next = clampPotValue(Number(event.currentTarget.value));
    if (next === valueRef.current) return;
    emitPreview(next);
    if (!pointerActiveRef.current) scheduleCommit(next);
  };

  const handlePointerDown = () => {
    flushPendingCommit();
    callbacksRef.current.onGestureStart?.();
    if (!pointerActiveRef.current) startValueRef.current = valueRef.current;
    pointerActiveRef.current = true;
    setDragging(true);
  };

  const finishPointerGesture = (cancelled: boolean) => {
    if (!pointerActiveRef.current) return;
    pointerActiveRef.current = false;
    setDragging(false);
    if (cancelled) {
      const start = startValueRef.current;
      if (valueRef.current !== start) {
        valueRef.current = start;
        callbacksRef.current.onInput(start);
      }
      setDisplayValue(start);
      callbacksRef.current.onCancel?.();
      return;
    }
    callbacksRef.current.onCommit(valueRef.current);
  };

  const handleDoubleClick = (event: ReactMouseEvent<HTMLInputElement>) => {
    event.preventDefault();
    event.stopPropagation();
    flushPendingCommit();
    if (valueRef.current === POT_DEFAULT) return;
    callbacksRef.current.onGestureStart?.();
    callbacksRef.current.onInput(POT_DEFAULT);
    valueRef.current = POT_DEFAULT;
    setDisplayValue(POT_DEFAULT);
    callbacksRef.current.onCommit(POT_DEFAULT);
  };

  return (
    <div className={`pot-slider${dragging ? " is-dragging" : ""}`} data-pot-slider="panel">
      <div className="pot-slider-head">
        <strong title={label}>{label}</strong>
        <output className="pot-slider-value">{displayValue}%</output>
      </div>
      <div
        className="pot-slider-track"
        style={{ "--pot-fraction": displayValue / 100 } as CSSProperties}
      >
        <span className="pot-slider-fill" aria-hidden="true" />
        <input
          ref={inputRef}
          type="range"
          min={POT_MIN}
          max={POT_MAX}
          step={1}
          value={displayValue}
          aria-label={`${label} position`}
          aria-valuetext={`${displayValue}%`}
          title="Drag to adjust · Wheel ±1% · Shift+wheel ±5% · Double-click resets to 50%"
          onChange={handleChange}
          onPointerDown={handlePointerDown}
          onPointerUp={() => finishPointerGesture(false)}
          onPointerCancel={() => finishPointerGesture(true)}
          onLostPointerCapture={() => finishPointerGesture(false)}
          onDoubleClick={handleDoubleClick}
          onBlur={flushPendingCommit}
        />
      </div>
    </div>
  );
}

export default PotentiometerKnob;
