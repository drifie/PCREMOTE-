/**
 * Folder row + recent-folder chips of the New Session sheet (design v2-02, middle phone):
 * "Folder        D:\Projects\invoice-tool ›" then a sideways row of chips (portfolio-site · notes-app · scripts).
 */
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Chip, Icon } from '@/core/ui';
import { colors, layout, type } from '@/shared/tokens';
import type { RecentFolder } from './model';

export interface FolderFieldProps {
  cwd: string | null;
  chips: RecentFolder[];
  onOpenPicker: () => void;
  onChip: (cwd: string) => void;
}

export function FolderField({ cwd, chips, onOpenPicker, onChip }: FolderFieldProps) {
  return (
    <View>
      <Pressable
        onPress={onOpenPicker}
        accessibilityRole="button"
        accessibilityLabel={cwd ? `Folder, ${cwd}` : 'Folder, none chosen'}
        accessibilityHint="Chooses the folder on your PC Claude works in"
        testID="folder-row"
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <Text style={styles.label}>Folder</Text>
        <Text style={[styles.value, !cwd && styles.placeholder]} numberOfLines={1} ellipsizeMode="head" testID="folder-value">
          {cwd ?? 'Choose…'}
        </Text>
        <Icon name="chevron.right" size={13} color={colors.glyph} weight="semibold" />
      </Pressable>
      {chips.length > 0 ? (
        <>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.chips}
            style={styles.chipStrip}
            testID="folder-chips"
          >
            {chips.map((f) => (
              <Chip key={f.cwd} label={f.name} onPress={() => onChip(f.cwd)} accessibilityLabel={`Use ${f.name}, ${f.cwd}`} testID={`folder-chip-${f.name}`} />
            ))}
          </ScrollView>
          <View style={styles.hairline} />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 50,
    marginHorizontal: layout.side,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.hairline,
  },
  pressed: { opacity: 0.6 },
  label: { ...type.body, color: colors.text },
  value: { ...type.mono, fontSize: 14.5, flex: 1, textAlign: 'right', color: colors.text },
  placeholder: { color: colors.text3, fontFamily: undefined, fontSize: 16 },
  chipStrip: { flexGrow: 0 },
  /** The strip bleeds to the screen edges (clearly scrollable); content starts on the 20pt margin. */
  chips: { gap: 8, paddingVertical: 10, paddingHorizontal: layout.side },
  hairline: { height: StyleSheet.hairlineWidth, backgroundColor: colors.hairline, marginHorizontal: layout.side },
});
