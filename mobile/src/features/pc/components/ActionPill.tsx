/** One quick-action pill: monochrome glyph + name on the neutral fill; spinner while running, green dot while a background action is live. */
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { CHROME_MAX_SCALE, Icon, StatusDot } from '@/core/ui';
import { colors } from '@/shared/tokens';
import { actionIcon, actionLabel } from '../format';
import type { PcAction } from '../types';

export interface ActionPillProps {
  action: PcAction;
  busy?: boolean;
  live?: boolean;
  /** May be async (confirm alert + request); the pill doesn't wait for it. */
  onPress: (action: PcAction) => void | Promise<void>;
}

export function ActionPill({ action, busy = false, live = false, onPress }: ActionPillProps) {
  const label = actionLabel(action);
  return (
    <Pressable
      onPress={() => {
        void onPress(action);
      }}
      disabled={busy}
      hitSlop={PILL_SLOP}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={action.confirm ? 'Asks before running on the PC' : 'Runs on the PC'}
      accessibilityValue={busy ? { text: 'Running' } : live ? { text: 'Running in the background' } : undefined}
      accessibilityState={{ busy, disabled: busy }}
      testID={`action-${action.id}`}
      style={({ pressed }) => [styles.pill, { opacity: pressed ? 0.6 : 1, transform: [{ scale: pressed ? 0.96 : 1 }] }]}
    >
      <View style={styles.glyph}>
        {busy ? <ActivityIndicator size="small" color={colors.text2} testID={`action-${action.id}-busy`} /> : <Icon name={actionIcon(action)} size={14} color={colors.text} weight="medium" />}
      </View>
      <Text style={styles.label} numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
        {label}
      </Text>
      {live && !busy ? <StatusDot tone="green" size={7} testID={`action-${action.id}-live`} /> : null}
    </Pressable>
  );
}

/** 32 pt pill (design density) + 6 pt above/below → a 44 pt touch target. */
const PILL_SLOP = { top: 6, bottom: 6 };

const styles = StyleSheet.create({
  pill: { minHeight: 32, paddingVertical: 4, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 10, paddingRight: 12, borderRadius: 10, backgroundColor: colors.fill },
  glyph: { width: 16, height: 16, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 14, fontWeight: '500', letterSpacing: -0.15, color: colors.text },
});
