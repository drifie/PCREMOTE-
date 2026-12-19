/**
 * Expo Router's system-path hook (re-exported by src/app/+native-intent.tsx). Every URL the OS hands the app —
 * the launch URL and later 'url' events — passes through here before the router sees it.
 *
 * Nothing is routed directly: a known link is queued for DeepLinkGate, which opens it once the app is paired,
 * unlocked and showing the tabs (on a cold start the router hasn't even mounted the lock yet, so waiting here would
 * hang the launch). The router itself only ever gets '/' (launch: index then picks Welcome or the tabs) or null
 * (already running: stay where you are). Unknown or malicious input never reaches the router.
 */
import { parseDeepLink } from './parse';
import { queueLink, queueRejected } from './pending';

export interface SystemPathEvent {
  path: string;
  initial: boolean;
}

export function redirectSystemPath({ path, initial }: SystemPathEvent): string | null {
  try {
    const result = parseDeepLink(path);
    if (result.kind === 'open') queueLink(result.target);
    else if (result.kind === 'rejected') queueRejected();
  } catch {
    // Never throw from here — it would crash the launch.
  }
  return initial ? '/' : null;
}
