/**
 * /pair — find the PC, then enter the six-digit code. On success the PC is saved (PcStore via the session) and the
 * app opens on the Claude tab with nothing behind it to swipe back to. The glass back button walks code → address
 * → Welcome; the swipe-back gesture is off on the code step so a half-typed code isn't thrown away by accident.
 */
import { router, Stack } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, StyleSheet, View } from 'react-native';
import { colors } from '@/shared/tokens';
import { isMockMode } from '../api/config';
import { usePcSession } from '../api/session';
import type { PcRecord } from '../api/store';
import { NAV_INSET } from '../ui/chrome';
import { CircleButton } from '../ui/CircleButton';
import { useInsets } from '../ui/insets';
import { AddressStep } from './AddressStep';
import { CodeStep } from './CodeStep';
import { usePairFlow, type PairFlowOptions } from './usePairFlow';

export interface PairScreenProps {
  seed?: PairFlowOptions['seed'];
  /** Tests: the client used for a typed address. */
  createClient?: PairFlowOptions['createClient'];
}

/** Is the software keyboard up? (iOS: the will-events, so the padding changes with the keyboard animation.) */
function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const ios = Platform.OS === 'ios';
    const show = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', () => setVisible(true));
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setVisible(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return visible;
}

export function PairScreen({ seed, createClient }: PairScreenProps) {
  const insets = useInsets();
  const session = usePcSession();

  const onPaired = useCallback(
    async (pc: PcRecord) => {
      await session.signIn(pc);
      // Once the PC is saved, the root stack's pairing guard (RootNavigator, redirectTo="index") replaces Welcome and
      // Pair with the index route in the same render, and src/app/index.tsx opens Claude from there, so nothing is
      // left behind to swipe back to. A dismissAll() queued now would reach a stack that no longer has those screens
      // ("The action 'POP_TO_TOP' was not handled by any navigator"). In mock mode (screenshots) the guard keeps
      // Welcome/Pair open, so only there they are dismissed and Claude is opened from here.
      if (isMockMode()) {
        if (router.canDismiss()) router.dismissAll();
        router.replace('/claude');
      }
    },
    [session],
  );

  const flow = usePairFlow({ onPaired, seed, createClient });
  const keypad = Platform.OS === 'web' && flow.step === 'code';
  const keyboard = useKeyboardVisible();
  // The home-indicator inset only matters without a keyboard (or keypad): above the keyboard, Continue sits just on it.
  const bottomPad = keypad || keyboard ? 0 : insets.bottom;

  const onBack = () => {
    if (flow.back()) return;
    if (router.canGoBack()) router.back();
    else router.replace('/welcome');
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]} testID="pair-screen">
      <Stack.Screen options={{ gestureEnabled: flow.step === 'address' }} />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.nav}>
          <CircleButton icon="chevron.left" label={flow.step === 'code' ? 'Change PC address' : 'Back'} onPress={onBack} testID="pair-back" />
        </View>
        <View style={[styles.flex, { paddingBottom: bottomPad }]} testID="pair-body">
          {flow.step === 'address' || !flow.pc ? (
            <AddressStep address={flow.address} onChange={flow.setAddress} onSubmit={flow.checkAddress} checking={flow.checking} error={flow.addressError} />
          ) : (
            <CodeStep
              pc={flow.pc}
              code={flow.code}
              onChange={flow.setCode}
              pairing={flow.pairing}
              error={flow.error}
              locked={flow.locked}
              lockedSec={flow.lockedSec}
              shake={flow.shake}
              needsNewCode={flow.needsNewCode}
              onRetry={flow.retry}
            />
          )}
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  flex: { flex: 1 },
  nav: { paddingHorizontal: NAV_INSET, paddingTop: 6, flexDirection: 'row' },
});
