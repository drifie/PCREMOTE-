/**
 * The Live Tether pill — top-left of every tab root: "● LAPTOP · 1 running".
 * Reads useConnection(): state (online / connecting / offline / unpaired), pcName, and the detail the focused
 * screen set with useSetTetherDetail().
 */
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useConnection, type ConnectionInfo } from '@/shared/events';
import { colors } from '@/shared/tokens';
import { CHROME_MAX_SCALE } from './chrome';
import { Glass } from './Glass';
import { dotColor, type DotTone } from './StatusDot';

export interface TetherView {
  name: string;
  detail: string | null;
  tone: DotTone;
  accessibilityLabel: string;
}

/** Pure mapping from connection info to what the pill shows (tested). */
export function tetherView({ state, pcName, detail }: ConnectionInfo): TetherView {
  const name = pcName ?? 'PC';
  switch (state) {
    case 'online':
      return { name, detail, tone: 'green', accessibilityLabel: `${name}, online${detail ? `, ${detail}` : ''}` };
    case 'connecting':
      return { name, detail: 'Connecting…', tone: 'amber', accessibilityLabel: `${name}, connecting` };
    case 'offline':
      return { name, detail: 'Offline', tone: 'grey', accessibilityLabel: `${name}, offline` };
    default:
      return { name: 'Not paired', detail: null, tone: 'grey', accessibilityLabel: 'Not paired with a PC' };
  }
}

export interface LiveTetherProps {
  onPress?: () => void;
  /** VoiceOver hint for the tappable pill (e.g. "Reconnect"). */
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function LiveTether({ onPress, accessibilityHint, style, testID = 'live-tether' }: LiveTetherProps) {
  const view = tetherView(useConnection());
  const [pulse] = useState(() => new Animated.Value(1));
  const connecting = view.tone === 'amber';

  useEffect(() => {
    if (!connecting) {
      pulse.setValue(1);
      return;
    }
    let loop: Animated.CompositeAnimation | null = null;
    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .catch(() => false)
      .then((reduce) => {
        if (cancelled || reduce) return;
        loop = Animated.loop(
          Animated.sequence([
            Animated.timing(pulse, { toValue: 0.35, duration: 700, useNativeDriver: true }),
            Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
          ]),
        );
        loop.start();
      });
    return () => {
      cancelled = true;
      loop?.stop();
    };
  }, [connecting, pulse]);

  const pill = (
    <Glass radius={16} style={styles.pill}>
      <Animated.View style={[styles.dot, { backgroundColor: dotColor(view.tone), opacity: pulse }]} />
      <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
        {view.name}
        {view.detail ? <Text style={styles.detail}>{` · ${view.detail}`}</Text> : null}
      </Text>
    </Glass>
  );

  if (!onPress) {
    return (
      <View style={[styles.wrap, style]} accessible accessibilityRole="text" accessibilityLabel={view.accessibilityLabel} testID={testID}>
        {pill}
      </View>
    );
  }
  return (
    <Pressable
      onPress={onPress}
      // 32pt pill → 44pt touch target: offline it is the Reconnect button, the only way to skip a 30 s backoff.
      hitSlop={TETHER_SLOP}
      accessibilityRole="button"
      accessibilityLabel={view.accessibilityLabel}
      accessibilityHint={accessibilityHint}
      testID={testID}
      style={({ pressed }) => [styles.wrap, { opacity: pressed ? 0.7 : 1 }, style]}
    >
      {pill}
    </Pressable>
  );
}

const TETHER_SLOP = { top: 6, bottom: 6 };

const styles = StyleSheet.create({
  wrap: { flexShrink: 1, alignSelf: 'center' },
  pill: { minHeight: 32, paddingVertical: 4, flexDirection: 'row', alignItems: 'center', paddingLeft: 11, paddingRight: 13, flexShrink: 1 },
  dot: { width: 7, height: 7, borderRadius: 3.5, marginRight: 7 },
  name: { fontSize: 13, fontWeight: '600', color: colors.text, letterSpacing: 0.1, flexShrink: 1 },
  detail: { fontWeight: '500', color: colors.text2, letterSpacing: 0 },
});
