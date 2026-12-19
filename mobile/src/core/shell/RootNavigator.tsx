/**
 * The root stack and the routing gate.
 * Paired → (tabs), chat, sheets and full-screen viewers. Not paired → welcome / pair only (both are always
 * reachable in mock mode so their screens can be screenshotted). While PcStore loads, both groups stay open so a
 * deep link isn't thrown away, and the splash screen covers the app. Notification links (pcremote://…) are queued by
 * +native-intent and opened by DeepLinkGate once paired and unlocked.
 */
import * as SplashScreen from 'expo-splash-screen';
import { DefaultTheme, Stack, ThemeProvider, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo } from 'react';
import { Platform } from 'react-native';
import { colors, radius } from '@/shared/tokens';
import { isMockMode } from '../api/config';
import { usePcSession } from '../api/session';
import { DeepLinkGate } from '../links/DeepLinkGate';
import { useLock } from '../lock/LockProvider';
import { WEB_SHEET_TOP } from './DeviceFrame';

SplashScreen.preventAutoHideAsync().catch(() => undefined);

const sheet = {
  presentation: 'formSheet' as const,
  sheetAllowedDetents: [1],
  sheetGrabberVisible: true,
  sheetCornerRadius: radius.sheet,
  contentStyle: { backgroundColor: colors.canvas },
};

/** Web (screenshots): draw the large-detent sheet like iOS — below the status bar, rounded top, dim band above. */
const webSheet = {
  ...sheet,
  contentStyle: {
    backgroundColor: colors.canvas,
    marginTop: WEB_SHEET_TOP,
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    overflow: 'hidden' as const,
  },
};
const sheetOptions = Platform.OS === 'web' ? webSheet : sheet;

/** Dark full-screen viewers. They set their own light status bar with expo-status-bar's <StatusBar style="light" />. */
const fullScreenDark = {
  presentation: 'fullScreenModal' as const,
  animation: 'fade' as const,
  contentStyle: { backgroundColor: '#000000' },
};

const WEB_SHEET_ROUTE = /^\/(settings|new)(\/|$)/;

export function RootNavigator() {
  const { status } = usePcSession();
  const pathname = usePathname();
  // Navigation background = the warm canvas. On web, behind a sheet it's the dark band iOS shows above a large sheet.
  const behindSheet = Platform.OS === 'web' && WEB_SHEET_ROUTE.test(pathname);
  const theme = useMemo(
    () => ({ ...DefaultTheme, colors: { ...DefaultTheme.colors, background: behindSheet ? '#0E0E10' : colors.canvas, primary: colors.accent, card: colors.canvas, text: colors.text, border: colors.hairline } }),
    [behindSheet],
  );
  const { status: lockStatus } = useLock();
  const loading = status === 'loading';
  const paired = status === 'paired';
  // The splash stays up until the saved PC is known AND the Face ID lock has decided (no flash of content).
  const ready = !loading && lockStatus !== 'checking';

  useEffect(() => {
    if (ready) SplashScreen.hideAsync().catch(() => undefined);
  }, [ready]);

  return (
    <ThemeProvider value={theme}>
      <StatusBar style="dark" />
      <DeepLinkGate />
      {/* redirectTo names a route of this stack (not a link): a failing guard swaps its screens for that route in
          the same render. Not paired → Welcome. Paired → the entry route (src/app/index.tsx), which opens Claude. */}
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.canvas } }}>
        <Stack.Screen name="index" />
        <Stack.Protected guard={loading || paired} redirectTo="welcome">
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="session/[id]" options={{ animation: 'default' }} />
          <Stack.Screen name="new" options={sheetOptions} />
          <Stack.Screen name="settings" options={sheetOptions} />
          <Stack.Screen name="media/[id]" options={fullScreenDark} />
          <Stack.Screen name="pc-screen" options={fullScreenDark} />
        </Stack.Protected>
        <Stack.Protected guard={loading || !paired || isMockMode()} redirectTo="index">
          <Stack.Screen name="welcome" options={{ animation: 'fade' }} />
          <Stack.Screen name="pair" />
        </Stack.Protected>
      </Stack>
    </ThemeProvider>
  );
}
