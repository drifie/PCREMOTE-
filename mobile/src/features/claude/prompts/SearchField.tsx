/** iOS search field: fill capsule, magnifying glass, "Search" placeholder, clear button (design v2-02, right). */
import { Platform, Pressable, StyleSheet, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';
import { Icon } from '@/core/ui';
import { colors, layout, radius } from '@/shared/tokens';

export interface SearchFieldProps {
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function SearchField({ value, onChangeText, placeholder = 'Search', style, testID = 'search-field' }: SearchFieldProps) {
  return (
    <View style={[styles.wrap, style]}>
      <View style={styles.field}>
        <Icon name="magnifyingglass" size={16} color={colors.text3} weight="medium" />
        <TextInput
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={colors.text2}
          style={styles.input}
          returnKeyType="search"
          autoCorrect={false}
          autoCapitalize="none"
          clearButtonMode="never"
          accessibilityLabel={placeholder}
          accessibilityRole="search"
          testID={testID}
        />
        {value ? (
          <Pressable onPress={() => onChangeText('')} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear search" testID={`${testID}-clear`}>
            <Icon name="xmark.circle" size={17} color={colors.text3} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

/** Web screenshots only: no browser focus ring on text fields (iOS has none). */
const NO_OUTLINE = Platform.OS === 'web' ? ({ outlineStyle: 'none', outlineWidth: 0 } as object) : {};

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: layout.side - 4, paddingBottom: 8 },
  field: {
    height: 38,
    borderRadius: radius.pill,
    backgroundColor: colors.fill,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    gap: 7,
  },
  input: { ...NO_OUTLINE, flex: 1, fontSize: 16, color: colors.text, paddingVertical: 0, height: 38 },
});
