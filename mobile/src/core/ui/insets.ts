/**
 * Safe-area insets that never throw: zeros when no <SafeAreaProvider> is mounted
 * (shared renderWithApp() tests render screens without one).
 */
import { useContext } from 'react';
import { SafeAreaInsetsContext, type EdgeInsets } from 'react-native-safe-area-context';

const ZERO: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };

export function useInsets(): EdgeInsets {
  return useContext(SafeAreaInsetsContext) ?? ZERO;
}
