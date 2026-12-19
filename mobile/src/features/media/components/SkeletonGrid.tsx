/** Loading placeholder: pulsing fill-coloured squares in the gallery's 3-column grid (static with Reduce Motion). */
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, StyleSheet, View } from 'react-native';
import { colors } from '@/shared/tokens';
import { COLUMNS, GAP } from '../grid';

export function SkeletonGrid({ tile, rows = 6 }: { tile: number; rows?: number }) {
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
            Animated.timing(pulse, { toValue: 0.5, duration: 800, useNativeDriver: true }),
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
    <Animated.View style={[styles.grid, { opacity: pulse }]} testID="media-skeleton" accessible accessibilityRole="progressbar" accessibilityLabel="Loading photos and videos" accessibilityState={{ busy: true }}>
      {Array.from({ length: rows * COLUMNS }, (_, i) => (
        // Floor so float rounding never wraps the third column onto a new line.
        <View key={i} style={[styles.cell, { width: Math.floor(tile * 10) / 10, height: tile }]} />
      ))}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP },
  cell: { backgroundColor: colors.fill },
});
