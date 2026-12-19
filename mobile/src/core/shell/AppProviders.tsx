/**
 * Every app-wide provider, outermost first:
 * gestures → safe area → react-query → PC session (PcStore) → API client → live connection → Face ID lock →
 * (web mock device frame). The lock overlay covers the app; the toast host renders on top of everything — except
 * while locked or covered, when it shows nothing (core/ui/Toast).
 */
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Platform, StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { colors } from '@/shared/tokens';
import { ApiProvider } from '../api/ApiProvider';
import { isMockMode } from '../api/config';
import { createQueryClient, wireQueryFocus } from '../api/query';
import { PcSessionProvider } from '../api/session';
import { ConnectionProvider } from '../connection/ConnectionProvider';
import { LockOverlay } from '../lock/LockOverlay';
import { LockProvider } from '../lock/LockProvider';
import { ToastHost } from '../ui/Toast';
import { DeviceFrame } from './DeviceFrame';

export interface AppProvidersProps {
  children: ReactNode;
  queryClient?: QueryClient;
}

export function AppProviders({ children, queryClient }: AppProvidersProps) {
  const [client] = useState(() => {
    wireQueryFocus();
    return queryClient ?? createQueryClient();
  });
  const emulateIPhone = Platform.OS === 'web' && isMockMode();
  const app = (
    <>
      {children}
      <LockOverlay />
      <ToastHost />
    </>
  );
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <QueryClientProvider client={client}>
          <PcSessionProvider>
            <ApiProvider>
              <ConnectionProvider>
                <LockProvider>{emulateIPhone ? <DeviceFrame>{app}</DeviceFrame> : app}</LockProvider>
              </ConnectionProvider>
            </ApiProvider>
          </PcSessionProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({ root: { flex: 1, backgroundColor: colors.canvas } });
