/**
 * Shared clipboard: read the PC clipboard (GET), copy it to the phone (expo-clipboard), send the phone's
 * clipboard to the PC (PUT). `pc.clipboard.changed` carries only the length, so it triggers a refetch.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { withSystemPrompt } from '@/core/lock';
import { errorMessage, toast } from '@/core/ui';
import { ApiError, useApi } from '@/shared/api';
import { useBusEvent, useConnection } from '@/shared/events';
import { pcKeys, POLL } from '../keys';
import type { ClipboardText } from '../types';

/** The server's clipboard limit (UTF-8 bytes) — PUT answers 413 text_too_large above it. */
export const CLIPBOARD_MAX_BYTES = 1024 * 1024;
const TOO_BIG = 'Your iPhone clipboard is over 1 MB — too big to send.';

/** UTF-8 byte length of `text`, stopping early once it passes `limit` (no huge buffer for a huge clipboard). */
export function utf8Bytes(text: string, limit = Infinity): number {
  let bytes = 0;
  for (let i = 0; i < text.length && bytes <= limit; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4; // surrogate pair → one 4-byte code point
      i++;
    } else bytes += 3; // BMP (and a lone surrogate, which encodes as U+FFFD)
  }
  return bytes;
}

function isTooLarge(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 413 || err.code === 'text_too_large');
}

export function usePcClipboard(active: boolean) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { pcName } = useConnection();
  const pc = pcName || 'PC';

  const query = useQuery({
    queryKey: pcKeys.clipboard,
    queryFn: ({ signal }) => api.get<ClipboardText>('/api/pc/clipboard', { signal }),
    refetchInterval: active ? POLL.clipboardMs : false,
    staleTime: 3_000,
  });

  useBusEvent('pc.clipboard.changed', () => {
    void queryClient.invalidateQueries({ queryKey: pcKeys.clipboard });
  });

  /** Copy the PC clipboard to the phone — re-read first so the phone gets what's on the PC right now. */
  const copyToPhone = useMutation({
    mutationFn: async () => {
      let text = query.data?.text ?? '';
      let truncated = query.data?.truncated ?? false;
      let stale = false;
      try {
        const fresh = await queryClient.fetchQuery({
          queryKey: pcKeys.clipboard,
          queryFn: ({ signal }) => api.get<ClipboardText>('/api/pc/clipboard', { signal }),
          staleTime: 0,
        });
        text = fresh.text;
        truncated = fresh.truncated;
      } catch (err) {
        if (!text) throw err;
        stale = true; // PC unreachable: copy the last text shown, but say so — it may be minutes old.
      }
      if (!text) return { copied: false as const, truncated: false, stale: false };
      await Clipboard.setStringAsync(text);
      return { copied: true as const, truncated, stale };
    },
    onSuccess: (r) => {
      if (!r.copied) toast.info(`${pc}’s clipboard is empty`);
      else if (r.stale) toast.info('Copied to iPhone', `Couldn’t reach ${pc} — this is the last text shown`);
      // The server sends at most 1 MB of clipboard text — say so instead of silently copying part of it.
      else toast.success('Copied to iPhone', r.truncated ? 'Only the first 1 MB fits' : undefined);
    },
    onError: (err) => toast.error('Couldn’t copy', errorMessage(err, pcName)),
  });

  /** Send the phone's clipboard to the PC. */
  const sendToPc = useMutation({
    mutationFn: async () => {
      // iOS may show its "Allow Paste" sheet: no privacy-cover flash behind it.
      const text = await withSystemPrompt(() => Clipboard.getStringAsync());
      if (!text) return { sent: false as const, text };
      if (utf8Bytes(text, CLIPBOARD_MAX_BYTES) > CLIPBOARD_MAX_BYTES) throw new Error(TOO_BIG);
      await api.put<{ ok: true; length: number }>('/api/pc/clipboard', { text });
      return { sent: true as const, text };
    },
    onSuccess: (r) => {
      if (!r.sent) {
        toast.info('Your iPhone clipboard is empty');
        return;
      }
      queryClient.setQueryData<ClipboardText>(pcKeys.clipboard, { text: r.text, truncated: false });
      toast.success(`Sent to ${pc}`);
    },
    onError: (err) => toast.error(`Couldn’t send to ${pc}`, isTooLarge(err) ? TOO_BIG : errorMessage(err, pcName)),
  });

  return { query, copyToPhone, sendToPc };
}
