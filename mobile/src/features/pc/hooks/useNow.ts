/** Current time that re-renders every `everyMs` while `enabled` — for "Live · 5s ago". Jumps to now when (re)enabled. */
import { useClock } from './useClock';

export function useNow(everyMs = 1000, enabled = true): number {
  return useClock(everyMs, enabled)[0];
}
