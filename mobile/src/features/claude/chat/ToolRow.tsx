/**
 * A tool call, collapsed to one quiet white row (design v2-01: "✎ Edited invoice.ts ›", "▷ Ran the build · passed ›").
 * Tap to expand: the full command / path / pattern in mono, selectable.
 */
import { memo, useState } from 'react';
import { LayoutAnimation, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { haptic, Icon } from '@/core/ui';
import { colors, radius, type } from '@/shared/tokens';
import type { SessionMessage } from '../types';
import { toolView } from './model';

export const ToolRow = memo(function ToolRow({ message }: { message: SessionMessage }) {
  const [open, setOpen] = useState(false);
  const view = toolView(message);
  const canOpen = !!view.detail;
  const toggle = () => {
    if (!canOpen) return;
    haptic('selection');
    if (Platform.OS === 'ios') LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setOpen((o) => !o);
  };
  return (
    <Pressable
      onPress={toggle}
      disabled={!canOpen}
      accessibilityRole="button"
      accessibilityLabel={view.label}
      accessibilityHint={canOpen ? (open ? 'Hides the details' : `Shows the ${view.detailLabel.toLowerCase()}`) : undefined}
      accessibilityState={{ expanded: canOpen ? open : undefined }}
      testID={`tool-row-${message.id}`}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <View style={styles.row}>
        <Icon name={view.icon} size={16} color={colors.text2} weight="medium" />
        <Text style={styles.label} numberOfLines={1}>
          {view.label}
        </Text>
        {canOpen ? <Icon name={open ? 'chevron.down' : 'chevron.right'} size={13} color={colors.glyph} weight="semibold" /> : null}
      </View>
      {open ? (
        <View style={styles.detail} testID={`tool-detail-${message.id}`}>
          <Text style={styles.detailLabel}>
            {view.detailLabel} · {message.toolName}
          </Text>
          <Text style={styles.mono} selectable>
            {view.detail}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.card - 2, paddingHorizontal: 14 },
  pressed: { opacity: 0.7 },
  row: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 10 },
  label: { flex: 1, fontSize: 15, fontWeight: '400', color: colors.text, letterSpacing: -0.2 },
  detail: { paddingBottom: 12, gap: 6 },
  detailLabel: { ...type.caption, fontSize: 12, fontWeight: '500', color: colors.text3 },
  mono: { ...type.mono, fontSize: 13, lineHeight: 19, color: colors.text, backgroundColor: colors.fill, borderRadius: radius.tile, paddingHorizontal: 10, paddingVertical: 8, overflow: 'hidden' },
});
