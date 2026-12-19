/**
 * Small capsule: recent-folder chips ("portfolio-site"), quick-action pills ("Lock", "Server"), tags.
 * fill (default) = #ECEBE6 · surface = white · glass = floating chip over content/media.
 */
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { colors, radius, type } from '@/shared/tokens';
import { TEXT_COLORS } from './textColors';
import { Glass, type GlassTone } from './Glass';
import { Icon, type IconName } from './Icon';
import { StatusDot, type DotTone } from './StatusDot';

export interface ChipProps {
  label: string;
  icon?: IconName;
  /** A coloured status dot before the label (e.g. "● Live · 5s ago"). */
  dot?: DotTone;
  selected?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
  variant?: 'fill' | 'surface' | 'glass';
  tone?: GlassTone;
  mono?: boolean;
  size?: 'regular' | 'large';
  disabled?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function Chip({
  label,
  icon,
  dot,
  selected = false,
  onPress,
  onLongPress,
  variant = 'fill',
  tone = 'light',
  mono = false,
  size = 'regular',
  disabled = false,
  accessibilityLabel,
  style,
  testID,
}: ChipProps) {
  const dark = variant === 'glass' && tone === 'dark';
  const fg = selected ? TEXT_COLORS.accent : dark ? '#FFFFFF' : colors.text;
  const height = size === 'large' ? 36 : 32;
  const body = (
    <View style={[styles.row, { height, paddingHorizontal: size === 'large' ? 14 : 12 }]}>
      {dot ? <StatusDot tone={dot} size={7} /> : null}
      {icon ? <Icon name={icon} size={size === 'large' ? 16 : 15} color={fg} weight="medium" /> : null}
      <Text style={[styles.label, mono && type.mono, { color: fg }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
  const shell =
    variant === 'glass' ? (
      <Glass tone={tone} radius={radius.chip} interactive={!!onPress}>
        {body}
      </Glass>
    ) : (
      <View style={[{ borderRadius: radius.chip }, selected ? styles.selected : variant === 'surface' ? styles.surface : styles.fill]}>{body}</View>
    );

  if (!onPress && !onLongPress) {
    return (
      <View style={style} testID={testID} accessible accessibilityLabel={accessibilityLabel ?? label}>
        {shell}
      </View>
    );
  }
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected, disabled }}
      testID={testID}
      style={({ pressed }) => [{ opacity: disabled ? 0.4 : pressed ? 0.7 : 1 }, style]}
    >
      {shell}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  label: { fontSize: 14, fontWeight: '500', letterSpacing: -0.1 },
  fill: { backgroundColor: colors.fill },
  surface: { backgroundColor: colors.surface },
  selected: { backgroundColor: 'rgba(0,102,255,0.10)' },
});
