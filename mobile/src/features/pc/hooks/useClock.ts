/**
 * A phone-time value that moves forward on a timer while `running` — the clock behind useNow ("Live · 5s ago") and the
 * screen preview's cache-busting stamp.
 * It is an external store read with useSyncExternalStore (not setState inside an effect): starting it (mount, or
 * `running` turning on) first brings the time up to date when it is older than `freshMs` — React sees the change right
 * after subscribing and re-renders at once — then it ticks every `everyMs`. `tick()` moves it to now on demand.
 */
import { useCallback, useState, useSyncExternalStore } from 'react';

interface Clock {
  get: () => number;
  tick: () => void;
  subscribe: (listener: () => void) => () => void;
  /** Catch up when older than `freshMs`, then tick every `everyMs` until the returned stop is called. */
  run: (everyMs: number, freshMs: number) => () => void;
}

function createClock(): Clock {
  let time = Date.now();
  const listeners = new Set<() => void>();
  const set = (next: number) => {
    if (next === time) return;
    time = next;
    for (const listener of listeners) listener();
  };
  const tick = () => set(Date.now());
  return {
    get: () => time,
    tick,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    run: (everyMs, freshMs) => {
      const now = Date.now();
      if (now - time > freshMs) set(now);
      const id = setInterval(tick, everyMs);
      return () => clearInterval(id);
    },
  };
}

/** `[time, tick]` — `time` starts at mount time; `tick()` sets it to now (e.g. a manual refresh). */
export function useClock(everyMs: number, running: boolean, freshMs = 0): [number, () => void] {
  const [clock] = useState(createClock);
  const subscribe = useCallback(
    (listener: () => void) => {
      const off = clock.subscribe(listener);
      const stop = running ? clock.run(everyMs, freshMs) : null;
      return () => {
        stop?.();
        off();
      };
    },
    [clock, everyMs, freshMs, running],
  );
  return [useSyncExternalStore(subscribe, clock.get), clock.tick];
}
