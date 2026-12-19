/** Circular nav button (44pt): glass by default; "accent" for the one primary round action (New Session Start). */
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { colors, layout } from '@/shared/tokens';
import { Glass, type GlassTone } from './Glass';
import { haptic as playHaptic } from './haptics';
import { Icon, type IconName } from './Icon';

export interface CircleButtonProps {
  icon: IconName;
  /** VoiceOver label — required, the button has no visible text. */
  label: string;
  onPress?: () => void;
  /** glass (default) · accent (cobalt fill, white glyph) · surface (white, no glass). */
  variant?: 'glass' | 'accent' | 'surface';
  tone?: GlassTone;
  size?: number;
  iconSize?: number;
  disabled?: boolean;
  /** Light tap feedback (default on for accent). */
  haptic?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function CircleButton({
  icon,
  label,
  onPress,
  variant = 'glass',
  tone = 'light',
  size = layout.circleButton,
  iconSize,
  disabled = false,
  haptic,
  style,
  testID,
}: CircleButtonProps) {
  const glyphColor = variant === 'accent' ? '#FFFFFF' : tone === 'dark' ? '#FFFFFF' : colors.text;
  const glyph = <Icon name={icon} size={iconSize ?? Math.round(size * 0.43)} color={glyphColor} weight="medium" />;
  const shape: ViewStyle = { width: size, height: size, borderRadius: size / 2 };

  return (
    <Pressable
      onPress={() => {
        if (haptic ?? variant === 'accent') playHaptic('light');
        onPress?.();
      }}
      disabled={disabled}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      testID={testID}
      style={({ pressed }) => [shape, { opacity: disabled ? 0.4 : pressed ? 0.7 : 1, transform: [{ scale: pressed ? 0.94 : 1 }] }, style]}
    >
      {variant === 'glass' ? (
        <Glass tone={tone} interactive radius={size / 2} style={[shape, styles.center]}>
          {glyph}
        </Glass>
      ) : (
        <View style={[shape, styles.center, variant === 'accent' ? styles.accent : styles.surface]}>{glyph}</View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center' },
  accent: { backgroundColor: colors.accent },
  surface: { backgroundColor: colors.surface },
});
