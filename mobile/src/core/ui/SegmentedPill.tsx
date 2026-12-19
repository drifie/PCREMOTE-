/** Glass segmented capsule (Media "All · Photos · Videos"): the selected segment is a white raised capsule. */
import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';
import { colors } from '@/shared/tokens';
import { Glass, type GlassTone } from './Glass';
import { CHROME_MAX_SCALE } from './chrome';
import { haptic } from './haptics';

export interface SegmentOption<K extends string = string> {
  key: K;
  label: string;
}

export interface SegmentedPillProps<K extends string = string> {
  options: SegmentOption<K>[];
  value: K;
  onChange: (key: K) => void;
  tone?: GlassTone;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function SegmentedPill<K extends string>({ options, value, onChange, tone = 'light', style, testID }: SegmentedPillProps<K>) {
  const dark = tone === 'dark';
  return (
    <Glass tone={tone} radius={20} style={[styles.shell, style]} testID={testID} accessibilityRole="tablist">
      {options.map((o) => {
        const selected = o.key === value;
        return (
          <Pressable
            key={o.key}
            onPress={() => {
              if (!selected) haptic('selection');
              onChange(o.key);
            }}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={o.label}
            style={[styles.segment, selected && (dark ? styles.selectedDark : styles.selected)]}
          >
            <Text style={[styles.label, { color: dark ? '#FFFFFF' : selected ? colors.text : colors.text2 }, selected && styles.labelSelected]} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </Glass>
  );
}

const styles = StyleSheet.create({
  shell: { flexDirection: 'row', alignSelf: 'flex-start', padding: 4, gap: 2 },
  segment: { minHeight: 32, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 4, alignItems: 'center', justifyContent: 'center' },
  selected: {
    backgroundColor: colors.surface,
    shadowColor: '#28241E',
    shadowOpacity: 0.1,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  selectedDark: { backgroundColor: 'rgba(255,255,255,0.22)' },
  label: { fontSize: 15, fontWeight: '500', letterSpacing: -0.2 },
  labelSelected: { fontWeight: '600' },
});
