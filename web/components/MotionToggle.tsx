"use client";

import { useSyncExternalStore } from "react";

const CHANGED = "motionchange";
export const motionIsOff = () => document.documentElement.dataset.motion === "off";

export function onMotionChange(listener: () => void, signal?: AbortSignal) {
  addEventListener(CHANGED, listener, { signal });
  return () => removeEventListener(CHANGED, listener);
}

/** Stops everything that moves on its own. Hidden when the system already asks for less motion. */
export function MotionToggle() {
  const isOff = useSyncExternalStore(onMotionChange, motionIsOff, () => false);
  function toggle() {
    document.documentElement.dataset.motion = isOff ? "on" : "off";
    dispatchEvent(new Event(CHANGED));
  }
  const label = isOff ? "Play background animation" : "Pause background animation";
  return (
    <button type="button" className="motion-toggle" onClick={toggle} aria-label={label} title={label}>
      <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden><path d={isOff ? "M4 2.500v11l9-5.500z" : "M3.500 2.500h3v11h-3zM9.500 2.500h3v11h-3z"} /></svg>
    </button>
  );
}
