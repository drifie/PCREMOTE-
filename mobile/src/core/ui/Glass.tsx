/**
 * Glass — ONLY for floating chrome (tab bar, circle buttons, tether pill, floating capsules, approval panel).
 * iOS 26: native Liquid Glass (GlassView). Older iOS: system material BlurView. Web: CSS backdrop-filter
 * with the design's tint + 0.5pt specular edge. Android: translucent fill.
 */
import { BlurView } from 'expo-blur';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import type { ReactNode } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import { colors, radius as radii, shadow } from '@/shared/tokens';

export type GlassTone = 'light' | 'dark';

export interface GlassProps extends ViewProps {
  tone?: GlassTone;
  /** Corner radius; default fully round (capsule). */
  radius?: number;
  /** iOS 26: glass reacts to touch (buttons). */
  interactive?: boolean;
  /** Soft ambient shadow (default on for light glass). */
  elevated?: boolean;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
}

let liquid: boolean | null = null;
/** iOS 26 Liquid Glass available (cached; false everywhere else or if the check throws). */
export function hasLiquidGlass(): boolean {
  if (liquid === null) {
    try {
      liquid = Platform.OS === 'ios' && isLiquidGlassAvailable();
    } catch {
      liquid = false;
    }
  }
  return liquid;
}

/** Web glass: what iOS 26 glass looks like on the warm canvas (gemini-review-01 §2 values). */
const webGlass: Record<GlassTone, ViewStyle> = {
  light: {
    backgroundColor: 'rgba(255,255,255,0.72)',
    borderWidth: 0.5,
    borderColor: 'rgba(255,255,255,0.85)',
    // react-native-web passes these through as CSS
    backdropFilter: 'blur(24px) saturate(180%)',
    WebkitBackdropFilter: 'blur(24px) saturate(180%)',
  } as ViewStyle,
  dark: {
    backgroundColor: 'rgba(28,30,36,0.62)',
    borderWidth: 0.5,
    borderColor: 'rgba(255,255,255,0.12)',
    backdropFilter: 'blur(24px) saturate(160%)',
    WebkitBackdropFilter: 'blur(24px) saturate(160%)',
  } as ViewStyle,
};

const darkShadow: ViewStyle = { shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 12, shadowOffset: { width: 0, height: 8 } };

export function Glass({ tone = 'light', radius = radii.pill, interactive = false, elevated, style, children, ...rest }: GlassProps) {
  const lift = elevated ?? tone === 'light';
  const shape: ViewStyle = { borderRadius: radius };

  if (hasLiquidGlass()) {
    return (
      <GlassView glassEffectStyle="regular" colorScheme={tone} isInteractive={interactive} style={[shape, style]} {...rest}>
        {children}
      </GlassView>
    );
  }

  if (Platform.OS === 'web') {
    return (
      <View style={[shape, webGlass[tone], lift && (tone === 'dark' ? darkShadow : shadow.glass), style]} {...rest}>
        {children}
      </View>
    );
  }

  if (Platform.OS === 'ios') {
    return (
      <View style={[shape, lift && (tone === 'dark' ? darkShadow : shadow.glass), style]} {...rest}>
        <BlurView
          tint={tone === 'dark' ? 'systemThinMaterialDark' : 'systemChromeMaterialLight'}
          intensity={80}
          style={[StyleSheet.absoluteFill, shape, styles.clip]}
        />
        {children}
      </View>
    );
  }

  return (
    <View style={[shape, { backgroundColor: tone === 'dark' ? colors.glassDark : 'rgba(255,255,255,0.86)' }, lift && shadow.glass, style]} {...rest}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({ clip: { overflow: 'hidden' } });
