/**
 * Plain full-width list row (Sessions, Files, Saved Prompts): no card, hairline separator starting at the text.
 *   Sessions: <ListRow title="portfolio-site" meta="now" status="running" subtitle="Updating the contact form…" />
 *   Files:    <ListRow icon="folder" title="invoice-tool" subtitle="24 items" chevron />
 */
import { Image } from 'expo-image';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import type { MediaSource } from '@/shared/api';
import { colors, layout, radius, type } from '@/shared/tokens';
import { Icon, type IconName } from './Icon';
import { StatusDot, type DotTone } from './StatusDot';

export interface ListRowProps {
  title: string;
  subtitle?: string | null;
  /** Small text on the title line, right-aligned ("now", "2m", "Yesterday"). */
  meta?: string | null;
  /** Status dot before the subtitle (tone or a status string like "running"). */
  status?: DotTone | string | null;
  /** Icon tile (fill-coloured tile, glyph in text colour — never coloured squares). */
  icon?: IconName;
  /** Thumbnail instead of an icon tile (expo-image, auth headers included). */
  thumb?: MediaSource | null;
  /** Anything else on the left (overrides icon/thumb). */
  leading?: ReactNode;
  /** Right side, vertically centred (value text, button, switch …). */
  trailing?: ReactNode;
  chevron?: boolean;
  titleMono?: boolean;
  subtitleMono?: boolean;
  subtitleLines?: number;
  separator?: boolean;
  /** Right inset of the hairline (default: the 20pt content margin, like every plain list; 0 = to the screen edge). */
  separatorInsetRight?: number;
  onPress?: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
  selected?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const LEADING = 36;
const GAP = 12;
const DOT_TONES = new Set(['green', 'amber', 'grey', 'red', 'accent']);

export function ListRow({
  title,
  subtitle,
  meta,
  status,
  icon,
  thumb,
  leading,
  trailing,
  chevron = false,
  titleMono = false,
  subtitleMono = false,
  subtitleLines = 1,
  separator = true,
  separatorInsetRight = layout.side,
  onPress,
  onLongPress,
  disabled = false,
  selected = false,
  accessibilityLabel,
  accessibilityHint,
  style,
  testID,
}: ListRowProps) {
  const lead =
    leading ??
    (thumb ? (
      <Image source={{ uri: thumb.uri, headers: thumb.headers }} style={styles.thumb} contentFit="cover" transition={150} accessible={false} />
    ) : icon ? (
      <View style={styles.tile}>
        <Icon name={icon} size={19} color={colors.text} />
      </View>
    ) : null);
  const textLeft = layout.side + (lead ? LEADING + GAP : 0);
  const dot = status ? (DOT_TONES.has(status) ? <StatusDot tone={status as DotTone} size={7} /> : <StatusDot status={status} size={7} />) : null;

  const label = accessibilityLabel ?? [title, meta, subtitle].filter(Boolean).join(', ');

  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled || (!onPress && !onLongPress)}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled, selected }}
      testID={testID}
      style={({ pressed }) => [styles.row, (pressed || selected) && styles.pressed, disabled && styles.disabled, style]}
    >
      {lead ? <View style={styles.leading}>{lead}</View> : null}
      <View style={styles.body}>
        <View style={styles.titleLine}>
          <Text style={[styles.title, titleMono && type.mono]} numberOfLines={1}>
            {title}
          </Text>
          {meta ? (
            <Text style={styles.meta} numberOfLines={1}>
              {meta}
            </Text>
          ) : null}
        </View>
        {subtitle ? (
          <View style={styles.subtitleLine}>
            {dot}
            <Text style={[styles.subtitle, subtitleMono && type.mono]} numberOfLines={subtitleLines}>
              {subtitle}
            </Text>
          </View>
        ) : null}
      </View>
      {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
      {chevron ? <Icon name="chevron.right" size={14} color={colors.glyph} weight="semibold" style={styles.chevron} /> : null}
      {separator ? <View style={[styles.separator, { left: textLeft, right: separatorInsetRight }]} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: layout.rowMinHeight,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: layout.side,
    paddingRight: layout.side,
    backgroundColor: colors.canvas,
  },
  pressed: { backgroundColor: 'rgba(17,18,20,0.04)' },
  disabled: { opacity: 0.45 },
  leading: { width: LEADING, marginRight: GAP, alignItems: 'center', justifyContent: 'center' },
  tile: { width: LEADING, height: LEADING, borderRadius: radius.tile, backgroundColor: colors.fill, alignItems: 'center', justifyContent: 'center' },
  thumb: { width: LEADING, height: LEADING, borderRadius: 8, backgroundColor: colors.fill },
  body: { flex: 1, paddingVertical: 13, gap: 3 },
  titleLine: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  title: { ...type.rowTitle, color: colors.text, flex: 1 },
  meta: { ...type.caption, color: colors.text3 },
  subtitleLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  subtitle: { ...type.secondary, color: colors.text2, flex: 1 },
  trailing: { marginLeft: 10 },
  chevron: { marginLeft: 8 },
  separator: { position: 'absolute', bottom: 0, height: StyleSheet.hairlineWidth, backgroundColor: colors.hairline },
});
