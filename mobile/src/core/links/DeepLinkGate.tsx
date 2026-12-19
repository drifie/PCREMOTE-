/**
 * Opens the waiting deep link (see pending.ts) once the app can show it:
 *   - a PC is paired (a link tapped before pairing opens right after pairing, within the 10 min TTL),
 *   - the Face ID lock is open and no privacy cover is up (links tapped while locked wait for Face ID),
 *   - the entry routes are done (index has redirected; not on Welcome / Pair).
 * A refused pcremote:// link shows a short toast instead, as soon as any screen is showing (Welcome and Pair too: the
 * toast names nothing) — and only for a short while (pending.ts), so it never pops up minutes later after pairing.
 * Mock mode on web (screenshots): `?link=<url-encoded pcremote:// URL>` feeds a link through the same path.
 */
import { useCanDismiss, usePathname } from 'expo-router';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { isMockMode } from '../api/config';
import { usePcSession } from '../api/session';
import { useLock } from '../lock/LockProvider';
import { toast } from '../ui/Toast';
import { redirectSystemPath } from './intent';
import { openTarget } from './open';
import type { DeepLinkTarget } from './parse';
import { getPendingSnapshot, subscribeLinks, takeLink } from './pending';

const ENTRY_ROUTES = new Set(['/', '/welcome', '/pair']);

/** How long the second step of a folder link waits for the first one to show the Files tab. */
export const SECOND_STEP_TTL_MS = 2_000;

interface SecondStep {
  target: DeepLinkTarget;
  /** Where the app was when step 1 ran / where step 1 should land. */
  from: string;
  at: string;
  until: number;
}

let demoFed = false;
/** Web mock mode only: treat `?link=` like a launch URL. */
function feedDemoLink() {
  if (demoFed || Platform.OS !== 'web' || !isMockMode()) return;
  demoFed = true;
  const search = String(globalThis.location?.search ?? '');
  const link = new URLSearchParams(search).get('link');
  if (link) redirectSystemPath({ path: link, initial: true });
}

export function useDeepLinkGate(): void {
  const { status: session } = usePcSession();
  const { status: lock, covered } = useLock();
  const pathname = usePathname();
  // From this render, not router.canDismiss(): right after a tab switch the imperative one still sees the old tab.
  const canDismiss = useCanDismiss();
  const pending = useSyncExternalStore(subscribeLinks, getPendingSnapshot, getPendingSnapshot);
  const visible = lock === 'unlocked' && !covered;
  const ready = session === 'paired' && visible && !ENTRY_ROUTES.has(pathname);
  // '/' is index still redirecting; the session must be known so the toast isn't shown under the splash screen.
  const canToast = session !== 'loading' && visible && pathname !== '/';

  // A destination that needs a second step once the first one has changed the screen (folder links).
  const secondStep = useRef<SecondStep | null>(null);

  useEffect(feedDemoLink, []);

  useEffect(() => {
    if (pending?.kind === 'rejected') {
      // Leaves a folder link that is still on its way alone: the effect runs again once the notice is taken.
      if (!canToast) return;
      if (takeLink()) toast.show({ title: 'Can’t open that link', message: 'It doesn’t point to anything in PC Remote.', tone: 'error', icon: 'link' });
      return;
    }
    if (!ready) return;
    const step = secondStep.current;
    if (step) {
      secondStep.current = null;
      // A newer link replaces it (also when the first step never moved the screen); so does running out of time,
      // so a step that got stuck can't fire much later when the user opens the Files tab by hand.
      if (!pending && Date.now() <= step.until) {
        if (pathname === step.from) {
          secondStep.current = step; // still on the way
          return;
        }
        if (pathname === step.at) openTarget(step.target, { pathname, canDismiss });
        return;
      }
    }
    if (!pending) return;
    const link = takeLink();
    if (!link || link.kind !== 'open') return;
    const at = openTarget(link.target, { pathname, canDismiss });
    if (at) secondStep.current = { target: link.target, from: pathname, at, until: Date.now() + SECOND_STEP_TTL_MS };
  }, [ready, canToast, pending, pathname, canDismiss]);
}

/** Renders nothing; mount once inside the root navigator. */
export function DeepLinkGate(): null {
  useDeepLinkGate();
  return null;
}
