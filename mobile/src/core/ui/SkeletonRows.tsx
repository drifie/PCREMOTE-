/** Loading placeholder rows shaped like ListRow (soft pulsing bars; static when Reduce Motion is on). */
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { colors, layout, radius } from '@/shared/tokens';

export interface SkeletonRowsProps {
  count?: number;
  /** Show a 36pt tile on the left (Files) — default off (Sessions). */
  leading?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const WIDTHS = [0.62, 0.48, 0.7, 0.55, 0.66, 0.44, 0.58, 0.52];

export function SkeletonRows({ count = 6, leading = false, style, testID = 'skeleton' }: SkeletonRowsProps) {
  const [pulse] = useState(() => new Animated.Value(1));

  useEffect(() => {
    let loop: Animated.CompositeAnimation | null = null;
    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .catch(() => false)
      .then((reduce) => {
        if (cancelled || reduce) return;
        loop = Animated.loop(
          Animated.sequence([
            Animated.timing(pulse, { toValue: 0.45, duration: 800, useNativeDriver: true }),
            Animated.timing(pulse, { toValue: 1, duration: 800, useNativeDriver: true }),
          ]),
        );
        loop.start();
      });
    return () => {
      cancelled = true;
      loop?.stop();
    };
  }, [pulse]);

  return (
    <Animated.View
      style={[{ opacity: pulse }, style]}
      testID={testID}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Loading"
      accessibilityState={{ busy: true }}
    >
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={styles.row}>
          {leading ? <View style={styles.tile} /> : null}
          <View style={styles.body}>
            <View style={[styles.bar, styles.title, { width: `${WIDTHS[i % WIDTHS.length] * 100}%` }]} />
            <View style={[styles.bar, styles.sub, { width: `${(WIDTHS[(i + 3) % WIDTHS.length] + 0.15) * 100}%` }]} />
          </View>
        </View>
      ))}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: layout.rowMinHeight, flexDirection: 'row', alignItems: 'center', paddingHorizontal: layout.side, gap: 12 },
  tile: { width: 36, height: 36, borderRadius: radius.tile, backgroundColor: colors.fill },
  body: { flex: 1, gap: 8 },
  bar: { borderRadius: 5, backgroundColor: colors.fill },
  title: { height: 13 },
  sub: { height: 10, maxWidth: '85%' },
});
