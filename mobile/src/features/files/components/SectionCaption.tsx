/** Small section header in a plain list ("Folders", "Drives"). */
import { StyleSheet, Text } from 'react-native';
import { colors, layout, type } from '@/shared/tokens';

export function SectionCaption({ title }: { title: string }) {
  return (
    <Text style={styles.caption} accessibilityRole="header">
      {title}
    </Text>
  );
}

const styles = StyleSheet.create({
  caption: { ...type.sectionHeader, color: colors.text3, paddingHorizontal: layout.side, paddingTop: 18, paddingBottom: 4 },
});
