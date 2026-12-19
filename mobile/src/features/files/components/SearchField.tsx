/** iOS search field under the large title: filters the open folder by name; "Cancel" closes it. */
import { Platform, Pressable, StyleSheet, Text, TextInput, View, type TextStyle } from 'react-native';
import { Icon } from '@/core/ui';
import { colors, layout, type } from '@/shared/tokens';
import { TEXT_COLORS } from '@/core/ui/textColors';

export interface SearchFieldProps {
  value: string;
  onChange: (text: string) => void;
  onCancel: () => void;
  placeholder?: string;
}

export function SearchField({ value, onChange, onCancel, placeholder = 'Search this folder' }: SearchFieldProps) {
  return (
    <View style={styles.wrap}>
      <View style={styles.field}>
        <Icon name="magnifyingglass" size={16} color={colors.text3} />
        <TextInput
          value={value}
          onChangeText={onChange}
          placeholder={placeholder}
          placeholderTextColor={colors.text2}
          autoFocus
          autoCorrect={false}
          autoCapitalize="none"
          clearButtonMode="never"
          returnKeyType="search"
          accessibilityLabel="Search this folder"
          style={styles.input}
          testID="files-search-input"
        />
        {value ? (
          <Pressable onPress={() => onChange('')} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear search" testID="files-search-clear">
            <Icon name="xmark.circle" size={17} color={colors.text3} />
          </Pressable>
        ) : null}
      </View>
      <Pressable onPress={onCancel} hitSlop={8} accessibilityRole="button" accessibilityLabel="Cancel search" testID="files-search-cancel">
        <Text style={styles.cancel}>Cancel</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: layout.side, paddingBottom: 12, marginTop: -4 },
  field: { flex: 1, height: 38, borderRadius: 12, backgroundColor: colors.fill, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, gap: 6 },
  // No browser focus ring in the web build (the field itself is the affordance, like iOS).
  input: { flex: 1, ...type.body, color: colors.text, paddingVertical: 0, height: 38, ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as unknown as TextStyle) : null) },
  cancel: { fontSize: 17, color: TEXT_COLORS.accent },
});
