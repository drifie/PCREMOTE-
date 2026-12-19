/** VoiceOver on? (live). Chrome that auto-hides or hides on tap stays visible while it is — a hidden control can't be found by swiping. */
import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

export function useScreenReader(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isScreenReaderEnabled?.()
      .then((v) => {
        if (alive) setOn(!!v);
      })
      .catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener?.('screenReaderChanged', (v: boolean) => setOn(!!v));
    return () => {
      alive = false;
      sub?.remove();
    };
  }, []);
  return on;
}
