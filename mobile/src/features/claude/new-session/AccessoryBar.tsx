/**
 * The bar that rides on top of the keyboard in New Session (design v2-02): Saved prompts · Photo · Folder.
 * Photo opens the photo picker (disabled when 10 photos are already attached) and shows how many are attached.
 */
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Glass, Icon, type IconName } from '@/core/ui';
import { colors, layout } from '@/shared/tokens';

interface Item {
  key: string;
  icon: IconName;
  label: string;
  a11y?: string;
  onPress?: () => void;
}

export interface AccessoryBarProps {
  onPrompts: () => void;
  onFolder: () => void;
  onPhoto?: () => void;
  /** Photos attached so far ("Photo · 2"). */
  photoCount?: number;
  bottomInset: number;
}

export function AccessoryBar({ onPrompts, onFolder, onPhoto, photoCount = 0, bottomInset }: AccessoryBarProps) {
  const items: Item[] = [
    { key: 'prompts', icon: 'bookmark', label: 'Saved prompts', onPress: onPrompts },
    { key: 'photo', icon: 'photo', label: photoCount > 0 ? `Photo · ${photoCount}` : 'Photo', a11y: photoCount > 0 ? `Add photos, ${photoCount} attached` : 'Add photos', onPress: onPhoto },
    { key: 'folder', icon: 'folder', label: 'Folder', onPress: onFolder },
  ];
  return (
    <View style={[styles.wrap, { paddingBottom: bottomInset + 8 }]} testID="accessory-bar">
      <Glass radius={22} style={styles.bar}>
        {items.map((it) => (
          <Pressable
            key={it.key}
            onPress={it.onPress}
            disabled={!it.onPress}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel={it.a11y ?? it.label}
            accessibilityState={{ disabled: !it.onPress }}
            testID={`accessory-${it.key}`}
            style={({ pressed }) => [styles.item, { opacity: !it.onPress ? 0.4 : pressed ? 0.55 : 1 }]}
          >
            <Icon name={it.icon} size={17} color={colors.text} />
            <Text style={styles.label}>{it.label}</Text>
          </Pressable>
        ))}
      </Glass>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: layout.side - 8, paddingTop: 8 },
  bar: { height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', paddingHorizontal: 8 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 44, paddingHorizontal: 8 },
  label: { fontSize: 15, fontWeight: '500', color: colors.text, letterSpacing: -0.2 },
});
