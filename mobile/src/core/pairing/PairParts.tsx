/** Small building blocks of the pairing screens: the step heading, the "Found LAPTOP" badge, the code chip, messages. */
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, layout, type } from '@/shared/tokens';
import { TEXT_COLORS } from '@/core/ui/textColors';
import { Icon } from '../ui/Icon';

export function StepHeading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <View style={styles.heading}>
      <Text style={styles.title} accessibilityRole="header">
        {title}
      </Text>
      {children ? <View style={styles.sub}>{children}</View> : null}
    </View>
  );
}

/** Inline mono chip: `npm run pair`. */
export function CodeChip({ children }: { children: string }) {
  return (
    <View style={styles.chip}>
      <Text style={styles.chipText}>{children}</Text>
    </View>
  );
}

/** White pill with a green dot: "Found LAPTOP on your Tailscale network". */
export function FoundBadge({ text }: { text: string }) {
  return (
    <View style={styles.badge} accessible accessibilityLabel={text} testID="found-badge">
      <View style={styles.dot} />
      <Text style={styles.badgeText} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

/** Red inline message with a warning glyph (announced to VoiceOver). */
export function InlineError({ text, testID }: { text: string; testID?: string }) {
  return (
    <View style={styles.error} accessibilityLiveRegion="polite" accessibilityRole="alert" testID={testID}>
      <Icon name="exclamationmark.circle" size={16} color={colors.red} style={styles.errorIcon} />
      <Text style={styles.errorText}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  heading: { paddingHorizontal: layout.side, paddingTop: 22 },
  title: { fontSize: 32, fontWeight: '700', letterSpacing: -0.8, lineHeight: 38, color: colors.text },
  sub: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  chip: { backgroundColor: colors.fill, borderRadius: 7, paddingHorizontal: 8, paddingVertical: 3 },
  chipText: { ...type.mono, fontSize: 14, color: colors.text },
  badge: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.surface,
    borderRadius: 999,
    paddingHorizontal: 13,
    height: 34,
    maxWidth: '100%',
  },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.green },
  badgeText: { fontSize: 13.5, fontWeight: '500', color: colors.text, flexShrink: 1 },
  error: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  errorIcon: { marginTop: 1 },
  errorText: { ...type.caption, fontSize: 14, lineHeight: 19, color: TEXT_COLORS.red, flexShrink: 1 },
});
