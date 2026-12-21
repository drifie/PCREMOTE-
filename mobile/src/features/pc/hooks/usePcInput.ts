/** Remote input for Screen Peek control mode: POST /api/pc/input (click / drag / scroll / key / type). */
import { useCallback, useLayoutEffect, useRef } from 'react';
import { ApiError, useApi } from '@/shared/api';
import { errorMessage, toast } from '@/core/ui';
import { useConnection } from '@/shared/events';

export type PcInputEvent =
  | { type: 'click'; x: number; y: number; button?: 'left' | 'right' | 'middle'; double?: boolean }
  | { type: 'move'; x: number; y: number }
  | { type: 'drag'; fromX: number; fromY: number; toX: number; toY: number }
  | { type: 'scroll'; x: number; y: number; deltaY: number }
  | { type: 'key'; key: string }
  | { type: 'keys'; keys: string[] }
  | { type: 'type'; text: string };

const ERROR_TOAST_MS = 5_000;

/**
 * Fire-and-forget input sender. `onSent` runs after a successful send (Screen
 * Peek uses it to refresh the frame so the result shows right away — throttled
 * there as well). Failures toast at most once per ERROR_TOAST_MS so a drag
 * burst on a dropping connection doesn't spam.
 */
export function usePcInput(onSent?: () => void) {
  const api = useApi();
  const { pcName } = useConnection();
  const lastErrorAt = useRef(0);
  const sentRef = useRef(onSent);
  useLayoutEffect(() => {
    sentRef.current = onSent;
  }, [onSent]);

  const send = useCallback(
    async (event: PcInputEvent): Promise<boolean> => {
      try {
        await api.post('/api/pc/input', event, { timeoutMs: 15_000 });
        sentRef.current?.();
        return true;
      } catch (err) {
        const now = Date.now();
        if (now - lastErrorAt.current > ERROR_TOAST_MS) {
          lastErrorAt.current = now;
          const locked = err instanceof ApiError && err.code === 'screen_unavailable';
          toast.error(locked ? 'PC is locked' : 'Couldn’t send that to the PC', locked ? undefined : errorMessage(err, pcName));
        }
        return false;
      }
    },
    [api, pcName],
  );

  return { send };
}
