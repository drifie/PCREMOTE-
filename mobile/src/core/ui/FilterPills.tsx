/**
 * Sessions-style filter pills: "All · Active · Needs you (1)". Selected = soft cobalt capsule with cobalt text;
 * others plain text. Optional count badge (amber for "needs you").
 * Text contrast ≥ 4.5:1 (blueprint): the selected label is a slightly deeper cobalt than the accent (#0066FF on the
 * cobalt tint is only ~3.9:1), the amber badge digits are dark amber on the amber tint (#D97706 there is ~2.5:1).
 */
import { Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { colors, layout } from '@/shared/tokens';
import { CHROME_MAX_SCALE } from './chrome';
import { haptic } from './haptics';

/** Selected label on the 10% cobalt tint: 4.9:1. */
export const SELECTED_LABEL = '#0058DB';
/** Amber badge digits on the 14% amber tint: 5.6:1. */
export const AMBER_BADGE_TEXT = '#92400E';

export interface FilterOption<K extends string = string> {
  key: K;
  label: string;
  count?: number;
  countTone?: 'amber' | 'neutral';
}

export interface FilterPillsProps<K extends string = string> {
  options: FilterOption<K>[];
  value: K;
  onChange: (key: K) => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function FilterPills<K extends string>({ options, value, onChange, style, testID }: FilterPillsProps<K>) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.row}
      style={style}
      accessibilityRole="tablist"
      testID={testID}
    >
      {options.map((o) => {
        const selected = o.key === value;
        const count = o.count ?? 0;
        return (
          <Pressable
            key={o.key}
            // 34pt pill → a 44pt touch target (iOS minimum), like the PC action pills.
            hitSlop={PILLS_SLOP}
            onPress={() => {
              if (!selected) haptic('selection');
              onChange(o.key);
            }}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={count > 0 ? `${o.label}, ${count}` : o.label}
            style={({ pressed }) => [styles.pill, selected && styles.selected, pressed && !selected && styles.pressed]}
          >
            <Text style={[styles.label, selected && styles.labelSelected]} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{o.label}</Text>
            {count > 0 ? (
              <View style={[styles.badge, o.countTone === 'neutral' ? styles.badgeNeutral : styles.badgeAmber]}>
                <Text style={[styles.badgeText, { color: o.countTone === 'neutral' ? colors.text2 : AMBER_BADGE_TEXT }]} maxFontSizeMultiplier={CHROME_MAX_SCALE}>{count}</Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const PILLS_SLOP = { top: 5, bottom: 5 };

const styles = StyleSheet.create({
  row: { paddingHorizontal: layout.side - 4, gap: 4, alignItems: 'center' },
  pill: { minHeight: 34, borderRadius: 17, paddingHorizontal: 13, paddingVertical: 4, flexDirection: 'row', alignItems: 'center', gap: 7 },
  selected: { backgroundColor: 'rgba(0,102,255,0.10)' },
  pressed: { backgroundColor: 'rgba(17,18,20,0.05)' },
  label: { fontSize: 15, fontWeight: '500', color: colors.text, letterSpacing: -0.2 },
  labelSelected: { color: SELECTED_LABEL, fontWeight: '600' },
  badge: { minWidth: 20, minHeight: 20, borderRadius: 10, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  badgeAmber: { backgroundColor: 'rgba(217,119,6,0.14)' },
  badgeNeutral: { backgroundColor: colors.fill },
  badgeText: { fontSize: 12, fontWeight: '600' },
});
