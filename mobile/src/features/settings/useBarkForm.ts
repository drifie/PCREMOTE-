/**
 * The Bark form's draft: what's typed vs what the PC has saved. The key field starts empty — the PC never sends the
 * real key back — and empty means "keep the saved key". Saving sends only what changed.
 */
import { useState } from 'react';
import type { BarkPatch, BarkView } from './bark-api';
import { barkKeyProblem, barkServerProblem, parseBarkUrl } from './bark-format';

export interface BarkForm {
  server: string;
  deviceKey: string;
  setServer: (text: string) => void;
  /** Accepts a pasted Bark URL ("https://api.day.app/KEY/…") too: fills server + key. True when it did that. */
  setDeviceKey: (text: string) => boolean;
  serverError: string | null;
  keyError: string | null;
  dirty: boolean;
  /** The server field differs from what the PC has saved. */
  serverDirty: boolean;
  valid: boolean;
  /** Only the changed fields. */
  patch: () => BarkPatch;
  reset: () => void;
  /** Drops only the key draft — an unsaved server edit stays (used after removing the key). */
  resetKey: () => void;
}

export function useBarkForm(view: BarkView | undefined): BarkForm {
  const [serverDraft, setServerDraft] = useState<string | null>(null);
  const [keyDraft, setKeyDraft] = useState('');
  const saved = view?.server ?? '';
  const server = serverDraft ?? saved;
  const serverChanged = serverDraft !== null && serverDraft.trim() !== saved;
  const keyChanged = keyDraft.trim() !== '';
  const serverError = serverChanged ? barkServerProblem(server) : null;
  const keyError = barkKeyProblem(keyDraft);

  const setDeviceKey = (text: string) => {
    const parsed = parseBarkUrl(text);
    if (parsed) {
      setKeyDraft(parsed.deviceKey);
      if (parsed.server !== server.trim()) setServerDraft(parsed.server);
      return true;
    }
    setKeyDraft(text);
    return false;
  };

  return {
    server,
    deviceKey: keyDraft,
    setServer: setServerDraft,
    setDeviceKey,
    serverError,
    keyError,
    dirty: serverChanged || keyChanged,
    serverDirty: serverChanged,
    valid: !serverError && !keyError,
    patch: () => {
      const p: BarkPatch = {};
      if (serverChanged) p.server = server.trim();
      if (keyChanged) p.deviceKey = keyDraft.trim();
      return p;
    },
    reset: () => {
      setServerDraft(null);
      setKeyDraft('');
    },
    resetKey: () => setKeyDraft(''),
  };
}
