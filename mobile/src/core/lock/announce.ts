/**
 * VoiceOver announcements that respect the Face ID lock. Screens stay mounted under the lock screen and the privacy
 * cover (and the socket reconnects there), so a plain AccessibilityInfo.announceForAccessibility would read protected
 * content — a command Claude wants to run, a folder name — aloud on a locked phone.
 *   const announce = useAnnounce();  announce('Allow this command? npm test');
 * While locked / covered the text is held (only the latest) and spoken once the app is unlocked, if the screen that
 * asked is still there. Haptics for the same moment: check isLockOpen(useLock()) the same way.
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { AccessibilityInfo } from 'react-native';
import { useLock, type LockControl } from './LockProvider';

export function isOpen(lock: Pick<LockControl, 'status' | 'covered'>): boolean {
  return lock.status === 'unlocked' && !lock.covered;
}

export function useAnnounce(): (text: string) => void {
  const open = isOpen(useLock());
  // Read by the stable callback below; kept current as soon as each render commits.
  const openRef = useRef(open);
  useLayoutEffect(() => {
    openRef.current = open;
  }, [open]);
  const held = useRef<string | null>(null);

  useEffect(() => {
    if (!open || held.current === null) return;
    const text = held.current;
    held.current = null;
    AccessibilityInfo.announceForAccessibility?.(text);
  }, [open]);

  return useCallback((text: string) => {
    if (openRef.current) AccessibilityInfo.announceForAccessibility?.(text);
    else held.current = text;
  }, []);
}
