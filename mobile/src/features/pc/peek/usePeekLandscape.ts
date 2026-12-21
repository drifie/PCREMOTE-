/**
 * Screen Peek landscape lock: the "Landscape" chip rotates the phone (and the
 * peek viewport with it) so a wide desktop fills the screen. Toggling again —
 * or leaving the peek — restores the app's normal orientation behaviour.
 * Physical rotation is followed too, so the chip always shows the real state.
 */
import * as ScreenOrientation from 'expo-screen-orientation';
import { useCallback, useEffect, useState } from 'react';
import { Platform } from 'react-native';

export interface PeekLandscape {
  landscape: boolean;
  toggle: () => void;
}

function isLandscapeOrientation(o: ScreenOrientation.Orientation): boolean {
  return o === ScreenOrientation.Orientation.LANDSCAPE_LEFT || o === ScreenOrientation.Orientation.LANDSCAPE_RIGHT;
}

export function usePeekLandscape(): PeekLandscape {
  const [landscape, setLandscape] = useState(false);

  useEffect(() => {
    let sub: { remove: () => void } | undefined;
    try {
      sub = ScreenOrientation.addOrientationChangeListener(({ orientationInfo }) => {
        setLandscape((prev) => {
          const next = isLandscapeOrientation(orientationInfo.orientation);
          return prev === next ? prev : next;
        });
      });
    } catch {
      sub = undefined;
    }
    return () => {
      try {
        if (sub && typeof sub.remove === 'function') sub.remove();
      } catch {
        /* already removed */
      }
      // Leaving the peek always releases the lock (best effort, fire-and-forget).
      if (Platform.OS !== 'web') {
        try {
          void ScreenOrientation.unlockAsync().catch(() => undefined);
        } catch {
          /* no native module (tests/web) */
        }
      }
    };
  }, []);

  const toggle = useCallback(() => {
    setLandscape((prev) => {
      const next = !prev;
      if (Platform.OS !== 'web') {
        try {
          const p = next
            ? ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE)
            : ScreenOrientation.unlockAsync();
          void p?.catch(() => undefined);
        } catch {
          /* no native module (tests/web) */
        }
      }
      return next;
    });
  }, []);

  return { landscape, toggle };
}
