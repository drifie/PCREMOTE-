/**
 * "Send test notification": asks the PC to push a test through Bark for the first category that is switched on,
 * then says what happened (sent, or why not) in a toast. The PC allows one test per category every few seconds
 * (429 → "Wait N s").
 */
import { errorMessage, haptic, toast } from '@/core/ui';
import { ApiError } from '@/shared/api';
import { useConnection } from '@/shared/events';
import type { NotificationPrefs } from './api';
import { describeTestResult } from './bark-format';
import { testCategory, useSendTestNotification } from './notifications-api';

export interface TestNotification {
  send: () => void;
  sending: boolean;
  /** False when nothing would be sent (notifications off, or every kind off). */
  canSend: boolean;
}

export function useTestNotification(prefs: NotificationPrefs | undefined, opts: { before?: () => Promise<boolean> } = {}): TestNotification {
  const { pcName } = useConnection();
  const mutation = useSendTestNotification();
  const category = testCategory(prefs);

  const send = () => {
    if (!category || mutation.isPending) return;
    haptic('light');
    void (async () => {
      // e.g. the delivery screen saves unsaved edits first; false = stop (it already said why).
      if (opts.before && !(await opts.before())) return;
      mutation.mutate(category, {
        onSuccess: (r) => {
          const d = describeTestResult(r, pcName);
          if (d.ok) toast.success(d.title, d.message);
          else toast.error(d.title, d.message);
        },
        onError: (e) => {
          if (e instanceof ApiError && e.status === 429) toast.error('One moment', e.message || 'Wait a few seconds before another test.');
          else toast.error('Couldn’t send the test', errorMessage(e, pcName));
        },
      });
    })();
  };

  return { send, sending: mutation.isPending, canSend: !!category };
}
