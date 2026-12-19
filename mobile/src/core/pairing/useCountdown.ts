import { useEffect, useReducer } from 'react';

/** Whole seconds left until `until` (epoch ms), re-rendering every second while > 0. 0 when null or past. */
export function useCountdown(until: number | null, now: () => number = Date.now): number {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const left = until === null ? 0 : Math.max(0, Math.ceil((until - now()) / 1000));
  useEffect(() => {
    if (until === null) return;
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [until]);
  return left;
}
