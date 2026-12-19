/**
 * Capsule button. primary = the single cobalt action of a screen ("Pair with your PC", "Allow").
 * secondary = neutral fill ("Deny"). destructive = white row with red text ("Unpair this phone").
 * glass = floating glass ("Unlock with Face ID"). link = cobalt text. tertiary = quiet text ("Always allow …").
 */
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { colors, layout, radius } from '@/shared/tokens';
import { TEXT_COLORS } from './textColors';
import { Glass } from './Glass';
import { haptic as playHaptic } from './haptics';
import { Icon, type IconName } from './Icon';

export type PillButtonVariant = 'primary' | 'secondary' | 'destructive' | 'glass' | 'link' | 'tertiary';

export interface PillButtonProps {
  title: string;
  onPress?: () => void;
  variant?: PillButtonVariant;
  /** regular 52pt · compact 44pt. */
  size?: 'regular' | 'compact';
  icon?: IconName;
  loading?: boolean;
  disabled?: boolean;
  /** Stretch to the parent's width (default true for primary/secondary/destructive). */
  block?: boolean;
  /** Tap feedback (default on for primary). */
  haptic?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const LOOK: Record<PillButtonVariant, { bg?: string; fg: string; text: TextStyle }> = {
  primary: { bg: colors.accent, fg: '#FFFFFF', text: { fontSize: 17, fontWeight: '600' } },
  secondary: { bg: colors.fill, fg: colors.text, text: { fontSize: 17, fontWeight: '600' } },
  destructive: { bg: colors.surface, fg: colors.red, text: { fontSize: 17, fontWeight: '400' } },
  glass: { fg: colors.text, text: { fontSize: 17, fontWeight: '600' } },
  link: { fg: TEXT_COLORS.accent, text: { fontSize: 17, fontWeight: '500' } },
  tertiary: { fg: colors.text2, text: { fontSize: 14, fontWeight: '500' } },
};

export function PillButton({
  title,
  onPress,
  variant = 'primary',
  size = 'regular',
  icon,
  loading = false,
  disabled = false,
  block,
  haptic,
  accessibilityLabel,
  accessibilityHint,
  style,
  testID,
}: PillButtonProps) {
  const look = LOOK[variant];
  const height = variant === 'tertiary' ? 36 : size === 'compact' ? 44 : layout.buttonHeight;
  const stretch = block ?? (variant === 'primary' || variant === 'secondary' || variant === 'destructive');
  const inactive = disabled || loading;

  const content = (
    <View style={[styles.row, { height, paddingHorizontal: variant === 'link' || variant === 'tertiary' ? 4 : 22 }]}>
      {loading ? (
        <ActivityIndicator color={look.fg} testID={testID ? `${testID}-spinner` : undefined} />
      ) : (
        <>
          {icon ? <Icon name={icon} size={variant === 'tertiary' ? 15 : 19} color={look.fg} weight="medium" /> : null}
          <Text style={[look.text, { color: look.fg }]} numberOfLines={1}>
            {title}
          </Text>
        </>
      )}
    </View>
  );

  return (
    <Pressable
      onPress={() => {
        if (haptic ?? variant === 'primary') playHaptic('light');
        onPress?.();
      }}
      disabled={inactive}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: inactive, busy: loading }}
      testID={testID}
      style={({ pressed }) => [
        stretch ? styles.block : styles.inline,
        { opacity: disabled ? 0.4 : pressed ? 0.75 : 1, transform: [{ scale: pressed && variant !== 'link' && variant !== 'tertiary' ? 0.98 : 1 }] },
        style,
      ]}
    >
      {variant === 'glass' ? (
        <Glass interactive radius={radius.button}>
          {content}
        </Glass>
      ) : (
        <View style={[{ borderRadius: radius.button }, look.bg ? { backgroundColor: look.bg } : null]}>{content}</View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  block: { alignSelf: 'stretch' },
  inline: { alignSelf: 'center' },
});
