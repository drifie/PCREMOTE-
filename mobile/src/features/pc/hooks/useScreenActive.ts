/**
 * "Is the PC tab on screen right now?" — the navigator says it's focused AND the app is in the foreground AND it is
 * not behind the Face ID lock screen or the privacy cover (after > 60 s away AppState is 'active' again behind the
 * lock: nobody can see the screen, so no 2560px captures every 5 s over cellular).
 * Polling (status, screen preview, clipboard, Screen Peek frames) runs only while this is true.
 * Focus comes from expo-router's useIsFocused() (reads the route's focus during render — no navigation.isFocused()
 * call in render, which Expo Router warns about). Tests render screens bare, so they mock `useIsFocused`.
 */
import { useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { isLockOpen, useLock } from '@/core/lock';

export function useAppActive(): boolean {
  const [active, setActive] = useState(() => AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s: AppStateStatus) => setActive(s === 'active'));
    return () => sub.remove();
  }, []);
  return active;
}

export function useScreenActive(): boolean {
  const focused = useIsFocused();
  const active = useAppActive();
  const lock = useLock();
  return focused && active && isLockOpen(lock);
}
