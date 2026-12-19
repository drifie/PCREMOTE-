/**
 * Face ID lock state. Locks when the Face ID pref is on (shared/prefs, default on), biometrics are enrolled and a
 * PC is paired:
 *   - on a cold start (decided once, when the saved PC is known — pairing during this run never locks),
 *   - on returning after more than 60 s in the background.
 * Face ID prompts make the app "inactive", never "background", so they don't count as leaving. While the app is
 * unlocked and goes inactive or into the background, a privacy cover hides the content: 'inactive' arrives before
 * iOS takes the app-switcher snapshot, 'background' only after it (Control Center pulls show the cover too, as in
 * banking apps). Locking dismisses the keyboard so typing can't reach the hidden screen.
 * Locking asks for Face ID automatically once per lock / return; after that the button asks.
 * System prompts the app raises itself while unlocked (withSystemPrompt) don't put the cover up on 'inactive'.
 * Non-React code can read getLockStatus() / whenUnlocked(). The mirror starts as 'checking' until LockProvider
 * publishes the real state. Deep links don't await it (the launch URL resolves before the app mounts): they are
 * queued and core/links/DeepLinkGate opens them once useLock() reports 'unlocked'.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, Keyboard, Platform } from 'react-native';
import { getLockEnabled, useLockEnabled } from '@/shared/prefs';
import { isMockMode } from '../api/config';
import { usePcSession } from '../api/session';
import { biometryName, createDemoBiometrics, deviceBiometrics, SILENT_ERRORS, UNAVAILABLE_ERRORS, type BiometricAuth, type BiometryKind } from './biometrics';

/** Background time after which returning locks the app. */
export const LOCK_AFTER_MS = 60_000;

export type LockStatus = 'checking' | 'locked' | 'unlocked';

export interface LockControl {
  status: LockStatus;
  /** Privacy cover while the app is in the background (content hidden, nothing to tap). */
  covered: boolean;
  kind: BiometryKind | null;
  authenticating: boolean;
  /** Why the last attempt failed (null after a cancel). */
  message: string | null;
  unlock(): void;
}

const UNLOCKED: LockControl = { status: 'unlocked', covered: false, kind: null, authenticating: false, message: null, unlock: () => undefined };
const LockContext = createContext<LockControl>(UNLOCKED);

export function useLock(): LockControl {
  return useContext(LockContext);
}

// ---- module-level mirror for non-React callers (e.g. +native-intent waiting for unlock) ----
// 'checking' until LockProvider decides (it publishes 'unlocked' again on unmount, so tests never hang).
let currentStatus: LockStatus = 'checking';
const statusListeners = new Set<(s: LockStatus) => void>();

function publish(s: LockStatus) {
  currentStatus = s;
  for (const l of [...statusListeners]) l(s);
}

export function getLockStatus(): LockStatus {
  return currentStatus;
}

export function onLockStatus(fn: (s: LockStatus) => void): () => void {
  statusListeners.add(fn);
  return () => {
    statusListeners.delete(fn);
  };
}

/** Resolves once the app is unlocked (immediately when it already is). */
export function whenUnlocked(): Promise<void> {
  if (currentStatus === 'unlocked') return Promise.resolve();
  return new Promise((resolve) => {
    const off = onLockStatus((s) => {
      if (s === 'unlocked') {
        off();
        resolve();
      }
    });
  });
}

// ---- system prompts the app asks for itself (Face ID to turn the lock off, iOS "Allow Paste") ----
// They make the app 'inactive' like Control Center does, but the person is still right here: no privacy cover.
let systemPrompts = 0;

/**
 * Run `prompt` (something that shows an iOS system sheet over the app) without the privacy cover flashing up behind
 * it. Only 'inactive' is suppressed — actually leaving the app ('background') still covers.
 */
export async function withSystemPrompt<T>(prompt: () => Promise<T>): Promise<T> {
  systemPrompts += 1;
  try {
    return await prompt();
  } finally {
    systemPrompts -= 1;
  }
}

function defaultAuth(): BiometricAuth {
  const demo = isMockMode() && Platform.OS === 'web' && /[?&]lock=1\b/.test(String(globalThis.location?.search ?? ''));
  return demo ? createDemoBiometrics() : deviceBiometrics;
}

export interface LockProviderProps {
  children: ReactNode;
  auth?: BiometricAuth;
  /** Default 60 s. */
  graceMs?: number;
  now?: () => number;
  /** Default: the shared Face ID pref. */
  isEnabled?: () => Promise<boolean>;
}

interface State {
  status: LockStatus;
  kind: BiometryKind | null;
  message: string | null;
}

export function LockProvider({ children, auth: authProp, graceMs = LOCK_AFTER_MS, now = Date.now, isEnabled = getLockEnabled }: LockProviderProps) {
  const [auth] = useState(() => authProp ?? defaultAuth());
  const { status: session } = usePcSession();
  const [enabledPref] = useLockEnabled();
  const [state, setState] = useState<State>({ status: 'checking', kind: null, message: null });
  const [authenticating, setAuthenticating] = useState(false);
  const [covered, setCovered] = useState(false);
  const [promptTick, setPromptTick] = useState(0);

  const alive = useRef(true);
  const statusRef = useRef<LockStatus>('checking');
  const sessionRef = useRef(session);
  const enabledRef = useRef(enabledPref);
  const inFlight = useRef(false);
  const wantPrompt = useRef(false);
  const backgroundAt = useRef<number | null>(null);
  const decided = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      publish('unlocked');
    };
  }, []);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);
  useEffect(() => {
    enabledRef.current = enabledPref;
  }, [enabledPref]);
  useEffect(() => {
    statusRef.current = state.status;
    publish(state.status);
  }, [state.status]);

  const setStatus = useCallback((status: LockStatus, patch: Partial<State> = {}) => {
    statusRef.current = status;
    setState((s) => ({ ...s, ...patch, status }));
  }, []);

  /**
   * The biometry that would unlock, or null when the app shouldn't lock (pref off, nothing enrolled).
   * Fails closed on the pref: a keychain read error counts as "on" (the default). A failing biometry check stays
   * "can't lock" — without working biometrics the lock couldn't be opened.
   */
  const canLock = useCallback(async (): Promise<BiometryKind | null> => {
    const on = await isEnabled().catch(() => true);
    if (!on) return null;
    return auth.check().catch(() => null);
  }, [auth, isEnabled]);

  const lock = useCallback(
    (kind: BiometryKind) => {
      // The lock screen is an overlay: a focused field below would bring the keyboard back above it.
      Keyboard.dismiss();
      wantPrompt.current = true;
      setStatus('locked', { kind, message: null });
      setPromptTick((n) => n + 1);
    },
    [setStatus],
  );

  const unlock = useCallback(async () => {
    if (inFlight.current || statusRef.current !== 'locked') return;
    inFlight.current = true;
    wantPrompt.current = false;
    setAuthenticating(true);
    setState((s) => ({ ...s, message: null }));
    let res: Awaited<ReturnType<BiometricAuth['authenticate']>>;
    try {
      res = await auth.authenticate();
    } catch {
      res = { success: false, error: 'unknown' };
    }
    inFlight.current = false;
    if (!alive.current) return;
    setAuthenticating(false);
    if (res.success) {
      setStatus('unlocked', { message: null });
      return;
    }
    const error = res.error;
    if (UNAVAILABLE_ERRORS.has(error)) {
      // Biometrics were removed meanwhile: no biometrics → no lock.
      const kind = await auth.check().catch(() => null);
      if (!alive.current) return;
      if (!kind) {
        setStatus('unlocked', { message: null });
        return;
      }
    }
    if (SILENT_ERRORS.has(error)) return;
    setState((s) => {
      const name = biometryName(s.kind);
      const message =
        error === 'lockout'
          ? `${name} is locked after too many tries. Unlock your iPhone with its passcode, then try again.`
          : `${name} didn’t work. Try again.`;
      return { ...s, message };
    });
  }, [auth, setStatus]);

  const tryAutoPrompt = useCallback(() => {
    if (!wantPrompt.current || statusRef.current !== 'locked') return;
    // Face ID can only be asked while in front. 'unknown' (state not reported yet at launch) counts as in front;
    // an 'inactive' launch waits for the 'active' event, which calls this again.
    const appState = AppState.currentState;
    if (appState === 'background' || appState === 'inactive') return;
    void unlock();
  }, [unlock]);

  // A new lock asks for Face ID right away (once the lock screen has rendered). This effect drives an external system,
  // the iOS Face ID prompt; the state it sets (`authenticating`, the cleared message) only mirrors that prompt starting.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- starts the Face ID system prompt (external system); the state set only mirrors it
    if (promptTick) tryAutoPrompt();
  }, [promptTick, tryAutoPrompt]);

  // Cold start: decided once, when the saved PC is known. No paired PC → unlocked, decided right here in render
  // (status is only 'checking' before that first decision; the statusRef/publish effect above follows it).
  if (state.status === 'checking' && session === 'unpaired') setState((s) => (s.status === 'checking' ? { ...s, status: 'unlocked' } : s));
  // A paired PC → ask whether the lock can be used (pref on, biometrics enrolled).
  useEffect(() => {
    if (decided.current || session === 'loading') return;
    decided.current = true;
    if (session !== 'paired') return; // unlocked during render (above)
    void canLock().then((kind) => {
      if (!alive.current) return;
      if (kind) lock(kind);
      else setStatus('unlocked');
    });
  }, [session, canLock, lock, setStatus]);

  // Signed out (unpaired / token revoked): nothing left to protect, and Welcome must be usable.
  useEffect(() => {
    if (session === 'unpaired' && statusRef.current === 'locked') setStatus('unlocked', { message: null });
  }, [session, setStatus]);

  // Leaving and coming back.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      // Cover before the app-switcher snapshot. Not while locked/checking: the lock screen already hides the app,
      // and Face ID prompts (inactive) must not swap it for the cover.
      const shouldCover = () => statusRef.current === 'unlocked' && sessionRef.current === 'paired' && enabledRef.current !== false;
      if (next === 'inactive') {
        if (shouldCover() && systemPrompts === 0) setCovered(true);
        return;
      }
      if (next === 'background') {
        if (backgroundAt.current === null) backgroundAt.current = now();
        if (shouldCover()) setCovered(true);
        return;
      }
      if (next !== 'active') return;
      const since = backgroundAt.current;
      backgroundAt.current = null;
      if (since === null) {
        setCovered(false); // only went inactive (Control Center, a system alert)
        tryAutoPrompt(); // e.g. the first "active" after launch
        return;
      }
      if (statusRef.current === 'locked') {
        setCovered(false);
        wantPrompt.current = true;
        tryAutoPrompt();
        return;
      }
      if (statusRef.current !== 'unlocked' || sessionRef.current !== 'paired' || now() - since <= graceMs) {
        setCovered(false);
        return;
      }
      void canLock().then((kind) => {
        if (!alive.current) return;
        if (kind) lock(kind);
        setCovered(false);
      });
    });
    return () => sub.remove();
  }, [now, graceMs, canLock, lock, tryAutoPrompt]);

  const value = useMemo<LockControl>(
    () => ({ status: state.status, covered, kind: state.kind, authenticating, message: state.message, unlock: () => void unlock() }),
    [state, covered, authenticating, unlock],
  );

  return <LockContext.Provider value={value}>{children}</LockContext.Provider>;
}
