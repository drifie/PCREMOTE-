/**
 * Single vs double tap on the screenshot (Photos behaviour): a double tap zooms, a single tap — once it's clearly not
 * the first half of a double tap — shows/hides the controls.
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { GestureResponderEvent } from 'react-native';

export const DOUBLE_TAP_MS = 260;

export function useTaps(onSingle: () => void, onDouble: (at: { x: number; y: number }) => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const single = useRef(onSingle);
  const double = useRef(onDouble);
  // Always call the latest handlers (a single tap fires DOUBLE_TAP_MS later); synced in the commit, not during render.
  useLayoutEffect(() => {
    single.current = onSingle;
    double.current = onDouble;
  }, [onSingle, onDouble]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  return useCallback((e: GestureResponderEvent) => {
    const at = { x: e?.nativeEvent?.locationX ?? 0, y: e?.nativeEvent?.locationY ?? 0 };
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
      double.current(at);
      return;
    }
    timer.current = setTimeout(() => {
      timer.current = null;
      single.current();
    }, DOUBLE_TAP_MS);
  }, []);
}
