/**
 * The PC Remote app icon drawn in code (design: v2-00-first-run.jpg) — a raised white tile with a dark monitor
 * and a cobalt phone in front of it. Used on Welcome (large) and the Face ID lock (small). Decorative.
 */
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { colors } from '@/shared/tokens';

export interface AppIconProps {
  /** Tile edge in points (default 112, the Welcome size). */
  size?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const INK = '#1C1F24';
const SCREEN = '#2B3038';

/** The tile's soft, warm drop shadow, scaled to the tile size (kept as one object — see AppIcon). */
export function appIconShadow(size: number): ViewStyle {
  const s = (f: number) => Math.round(size * f * 10) / 10;
  return { shadowColor: '#28241E', shadowOpacity: 0.09, shadowRadius: s(0.14), shadowOffset: { width: 0, height: s(0.05) } };
}

export function AppIcon({ size = 112, style, testID = 'app-icon' }: AppIconProps) {
  const s = (f: number) => Math.round(size * f * 10) / 10;
  return (
    <View
      testID={testID}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.tile,
        { width: size, height: size, borderRadius: s(0.25) },
        // All four shadow props must live in ONE style object: react-native-web turns each object into its own
        // boxShadow, so a split (colour/opacity in the sheet, radius/offset inline) renders opaque black on web.
        appIconShadow(size),
        style,
      ]}
    >
      {/* monitor */}
      <View style={{ position: 'absolute', left: s(0.17), top: s(0.25), width: s(0.54), height: s(0.37), borderRadius: s(0.05), backgroundColor: INK, padding: s(0.028) }}>
        <View style={{ flex: 1, borderRadius: s(0.025), backgroundColor: SCREEN }} />
      </View>
      {/* stand: neck + foot */}
      <View style={{ position: 'absolute', left: s(0.41), top: s(0.62), width: s(0.06), height: s(0.075), backgroundColor: INK }} />
      <View style={{ position: 'absolute', left: s(0.32), top: s(0.69), width: s(0.24), height: s(0.035), borderRadius: s(0.02), backgroundColor: INK }} />
      {/* phone in front */}
      <View
        style={{
          position: 'absolute',
          left: s(0.56),
          top: s(0.38),
          width: s(0.25),
          height: s(0.41),
          borderRadius: s(0.07),
          backgroundColor: INK,
          padding: s(0.032),
          borderWidth: s(0.02),
          borderColor: colors.surface,
        }}
      >
        <View style={{ flex: 1, borderRadius: s(0.04), backgroundColor: colors.accent }} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    backgroundColor: '#FCFBF9',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(40,36,30,0.06)',
    overflow: 'visible',
  },
});
