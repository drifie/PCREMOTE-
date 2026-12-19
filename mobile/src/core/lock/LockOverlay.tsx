/**
 * The lock screen (design: v2-00-first-run.jpg, right): the app blurred behind, app icon, "Locked",
 * "Unlock to control LAPTOP", one glass "Unlock with Face ID" button. Also draws the opaque cover while the
 * cold-start check runs and the privacy blur while in the background.
 * iOS: rendered in a FullWindowOverlay so it covers native sheets and full-screen modals too.
 */
import { BlurView } from 'expo-blur';
import { StatusBar } from 'expo-status-bar';
import type { ReactNode } from 'react';
import { Platform, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { FullWindowOverlay } from 'react-native-screens';
import { useConnection } from '@/shared/events';
import { colors, type } from '@/shared/tokens';
import { TEXT_COLORS } from '@/core/ui/textColors';
import { AppIcon } from '../ui/AppIcon';
import { useInsets } from '../ui/insets';
import { PillButton } from '../ui/PillButton';
import { biometryIcon, biometryName } from './biometrics';
import { useLock } from './LockProvider';

const webBlur = {
  backgroundColor: 'rgba(246,245,241,0.55)',
  backdropFilter: 'blur(22px) saturate(140%)',
  WebkitBackdropFilter: 'blur(22px) saturate(140%)',
} as ViewStyle;

function Backdrop() {
  if (Platform.OS === 'ios') {
    return (
      <>
        <BlurView tint="systemThickMaterialLight" intensity={100} style={StyleSheet.absoluteFill} />
        <View style={[StyleSheet.absoluteFill, styles.wash]} />
      </>
    );
  }
  if (Platform.OS === 'web') return <View style={[StyleSheet.absoluteFill, webBlur]} />;
  return <View style={[StyleSheet.absoluteFill, styles.solid]} />;
}

export function LockOverlay({ overlay = Platform.OS === 'ios' }: { overlay?: boolean }) {
  const lock = useLock();
  const { pcName } = useConnection();
  const insets = useInsets();

  if (lock.status === 'unlocked' && !lock.covered) return null;

  let content: ReactNode;
  if (lock.status === 'checking') {
    content = <View style={[StyleSheet.absoluteFill, styles.opaque]} testID="lock-checking" />;
  } else {
    const locked = lock.status === 'locked';
    const name = biometryName(lock.kind);
    const subtitle = `Unlock to control ${pcName ?? 'your PC'}`;
    content = (
      <View style={StyleSheet.absoluteFill} accessibilityViewIsModal testID={locked ? 'lock-screen' : 'privacy-cover'}>
        <Backdrop />
        <View style={styles.center}>
          <AppIcon size={62} />
          {locked ? (
            <View accessible accessibilityLabel={`PC Remote is locked. ${subtitle}.`} style={styles.texts}>
              <Text style={styles.title} accessibilityRole="header">
                Locked
              </Text>
              <Text style={styles.subtitle}>{subtitle}</Text>
            </View>
          ) : null}
          {locked && lock.message ? (
            <Text style={styles.message} accessibilityLiveRegion="polite" accessibilityRole="alert" testID="lock-message">
              {lock.message}
            </Text>
          ) : null}
        </View>
        {locked ? (
          <View style={[styles.bottom, { bottom: insets.bottom + 44 }]}>
            <PillButton
              title={`Unlock with ${name}`}
              icon={biometryIcon(lock.kind)}
              variant="glass"
              onPress={lock.unlock}
              disabled={lock.authenticating}
              block={false}
              accessibilityHint={lock.kind === 'other' ? 'Asks for your iPhone passcode' : `Asks for ${name}, or your iPhone passcode`}
              testID="unlock-button"
            />
          </View>
        ) : null}
      </View>
    );
  }

  const host = (
    <View style={[StyleSheet.absoluteFill, styles.host]} pointerEvents="auto">
      {/* Dark clock and battery on the light lock screen / cover — also over the media viewer and Screen Peek, which
          set a light status bar. expo-status-bar's newest entry wins; theirs comes back when this unmounts. */}
      <StatusBar style="dark" />
      {content}
    </View>
  );
  return overlay ? <FullWindowOverlay>{host}</FullWindowOverlay> : host;
}

const styles = StyleSheet.create({
  host: { zIndex: 1500 },
  opaque: { backgroundColor: colors.canvas },
  wash: { backgroundColor: 'rgba(246,245,241,0.35)' },
  solid: { backgroundColor: 'rgba(246,245,241,0.98)' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40, paddingBottom: 96 },
  texts: { alignItems: 'center', marginTop: 22 },
  title: { fontSize: 24, fontWeight: '700', letterSpacing: -0.5, color: colors.text },
  subtitle: { ...type.body, fontSize: 16, color: colors.text2, marginTop: 3, textAlign: 'center' },
  message: { ...type.caption, fontSize: 14, color: TEXT_COLORS.red, marginTop: 14, textAlign: 'center' },
  bottom: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
});
