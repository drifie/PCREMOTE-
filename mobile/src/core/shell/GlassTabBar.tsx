/**
 * The floating Liquid Glass tab pill drawn in JS — used by the web tab layout so web screenshots match the
 * iOS 26 native tab bar (the iPhone uses NativeTabs). Design: 4 items, icon over label, the selected item on a
 * soft capsule with cobalt glyph + label.
 */
import type { ComponentRef, ReactNode, Ref } from 'react';
import { Pressable, StyleSheet, Text, View, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import { colors } from '@/shared/tokens';
import { Glass } from '../ui/Glass';
import { Icon } from '../ui/Icon';
import { useInsets } from '../ui/insets';
import type { TabDef } from './tabs';

export const TAB_ITEM_WIDTH = 70;
export const TAB_BAR_HEIGHT = 62;

/** The pill container (receives the TabList slot props on web). */
type ViewRef = Ref<ComponentRef<typeof View>>;

export function TabBarPill({ children, style, ref, ...rest }: { children?: ReactNode; style?: StyleProp<ViewStyle>; ref?: ViewRef }) {
  const insets = useInsets();
  return (
    <View ref={ref} pointerEvents="box-none" style={[styles.host, { bottom: Math.max(insets.bottom - 2, 14) }]} {...rest}>
      <Glass radius={TAB_BAR_HEIGHT / 2} style={[styles.pill, style, styles.pillOverride]} accessibilityRole="tablist">
        {children}
      </Glass>
    </View>
  );
}

export type TabButtonProps = Omit<PressableProps, 'ref'> & { tab: TabDef; isFocused?: boolean; ref?: ViewRef };

/** One tab item (receives isFocused/onPress from TabTrigger asChild). */
export function TabButton({ tab, isFocused = false, style: _style, ref, ...press }: TabButtonProps) {
  const color = isFocused ? colors.accent : colors.text2;
  return (
    <Pressable
      ref={ref}
      {...press}
      accessibilityRole="tab"
      accessibilityLabel={tab.title}
      accessibilityState={{ selected: isFocused }}
      testID={`tab-${tab.name}`}
      style={({ pressed }) => [styles.item, isFocused && styles.itemSelected, pressed && !isFocused && styles.itemPressed]}
    >
      <Icon name={isFocused ? tab.sfSelected : tab.sf} size={24} color={color} weight={isFocused ? 'semibold' : 'regular'} />
      <Text style={[styles.label, { color }]} numberOfLines={1}>
        {tab.title}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  pill: { height: TAB_BAR_HEIGHT, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 5 },
  pillOverride: { justifyContent: 'center', gap: 2 },
  item: { width: TAB_ITEM_WIDTH, height: TAB_BAR_HEIGHT - 10, borderRadius: (TAB_BAR_HEIGHT - 10) / 2, alignItems: 'center', justifyContent: 'center', gap: 2 },
  itemSelected: { backgroundColor: 'rgba(17,18,20,0.06)' },
  itemPressed: { backgroundColor: 'rgba(17,18,20,0.04)' },
  label: { fontSize: 10.5, fontWeight: '600', letterSpacing: 0.1 },
});
