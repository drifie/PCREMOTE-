/** Quiet section caption on the dashboard ("Quick actions", "Clipboard"). */
import { StyleSheet, Text } from 'react-native';
import { colors, layout } from '@/shared/tokens';

export function SectionLabel({ title }: { title: string }) {
  return (
    <Text style={styles.label} accessibilityRole="header">
      {title}
    </Text>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 13, fontWeight: '400', color: colors.text2, paddingHorizontal: layout.side, marginBottom: 8 },
});
