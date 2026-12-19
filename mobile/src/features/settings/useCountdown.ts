import { useEffect, useState } from 'react';

/** Whole seconds from now until `target` (0 once passed), or null without a target (NaN). */
function secondsUntil(target: number): number | null {
  return Number.isFinite(target) ? Math.max(0, Math.ceil((target - Date.now()) / 1000)) : null;
}

/**
 * Seconds left until `deadline` (ms on THIS phone's clock), ticking every second; 0 once passed; null without one.
 * Callers must not pass a PC timestamp here — phone and PC clocks can differ by minutes (see pairingDeadline).
 */
export function useCountdown(deadline: number | null | undefined): number | null {
  const target = typeof deadline === 'number' ? deadline : NaN;
  // The seconds are kept together with the deadline they were counted for, so a new deadline is picked up during
  // render (React's "store the previous prop in state" pattern) instead of by a setState inside the effect.
  const [state, setState] = useState(() => ({ target, seconds: secondsUntil(target) }));
  let seconds = state.seconds;
  // Object.is: NaN (no deadline) equals NaN, so "still no deadline" never re-renders.
  if (!Object.is(state.target, target)) {
    seconds = secondsUntil(target);
    setState({ target, seconds });
  }

  useEffect(() => {
    if (!Number.isFinite(target)) return;
    const id = setInterval(() => {
      const s = secondsUntil(target);
      // Same seconds as before: keep the same object so React skips the re-render (like setSeconds(sameNumber)).
      setState((prev) => (prev.target === target && prev.seconds === s ? prev : { target, seconds: s }));
      if (s === 0) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [target]);

  return seconds;
}
