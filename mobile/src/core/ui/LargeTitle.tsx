/** iOS Large Title (34 bold) with optional accessory (Files' chevron menu) and a caption line (mono path). */
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { colors, layout, type } from '@/shared/tokens';
import { Icon } from './Icon';

export interface LargeTitleProps {
  title: string;
  /** Rendered right after the title text. */
  accessory?: ReactNode;
  /** Shows a chevron-down after the title and makes it tappable (folder menu). */
  onPress?: () => void;
  subtitle?: string | null;
  subtitleMono?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function LargeTitle({ title, accessory, onPress, subtitle, subtitleMono = false, style, testID }: LargeTitleProps) {
  const heading = (
    <View style={styles.line}>
      <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
        {title}
      </Text>
      {onPress ? <Icon name="chevron.down" size={17} color={colors.text2} weight="semibold" style={styles.chevron} /> : null}
      {accessory}
    </View>
  );
  return (
    <View style={[styles.wrap, style]} testID={testID}>
      {onPress ? (
        <Pressable
          onPress={onPress}
          accessibilityRole="button"
          accessibilityLabel={`${title}, menu`}
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1, alignSelf: 'flex-start' })}
        >
          {heading}
        </Pressable>
      ) : (
        heading
      )}
      {subtitle ? (
        <Text style={[styles.subtitle, subtitleMono && styles.mono]} numberOfLines={1}>
          {subtitle}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: layout.side, paddingTop: 14, paddingBottom: 16 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { ...type.largeTitle, color: colors.text, flexShrink: 1 },
  chevron: { marginTop: 4 },
  subtitle: { ...type.caption, color: colors.text3, marginTop: 1 },
  mono: { ...type.mono, fontSize: 12, color: colors.text3 },
});
