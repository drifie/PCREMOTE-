/**
 * The iOS number pad, drawn — ONLY on the web (no system keyboard there; the web build is the mock-mode
 * screenshot/demo app). On the iPhone the hidden TextInput brings up the real system number pad instead.
 */
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useInsets } from '../ui/insets';
import { Icon } from '../ui/Icon';

const KEYS: { d: string; letters?: string }[][] = [
  [{ d: '1' }, { d: '2', letters: 'ABC' }, { d: '3', letters: 'DEF' }],
  [{ d: '4', letters: 'GHI' }, { d: '5', letters: 'JKL' }, { d: '6', letters: 'MNO' }],
  [{ d: '7', letters: 'PQRS' }, { d: '8', letters: 'TUV' }, { d: '9', letters: 'WXYZ' }],
];

export interface NumberPadProps {
  onDigit: (d: string) => void;
  onDelete: () => void;
  disabled?: boolean;
}

export function NumberPad({ onDigit, onDelete, disabled = false }: NumberPadProps) {
  const insets = useInsets();
  const key = (d: string, letters?: string) => (
    <Pressable
      key={d}
      onPress={() => onDigit(d)}
      disabled={disabled}
      accessibilityRole="keyboardkey"
      accessibilityLabel={d}
      testID={`key-${d}`}
      style={({ pressed }) => [styles.key, pressed && styles.keyPressed]}
    >
      <Text style={styles.digit}>{d}</Text>
      {letters ? <Text style={styles.letters}>{letters}</Text> : null}
    </Pressable>
  );
  return (
    <View style={[styles.pad, { paddingBottom: insets.bottom + 6 }]} testID="number-pad">
      {KEYS.map((row, i) => (
        <View key={i} style={styles.row}>
          {row.map((k) => key(k.d, k.letters))}
        </View>
      ))}
      <View style={styles.row}>
        <View style={styles.spacer} />
        {key('0')}
        <Pressable
          onPress={onDelete}
          disabled={disabled}
          accessibilityRole="keyboardkey"
          accessibilityLabel="Delete"
          testID="key-delete"
          style={({ pressed }) => [styles.spacer, styles.center, pressed && styles.deletePressed]}
        >
          <Icon name="delete.left" size={24} color="#111214" />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  pad: { backgroundColor: '#E3E3E6', paddingTop: 8, paddingHorizontal: 6, gap: 7, borderTopLeftRadius: 26, borderTopRightRadius: 26 },
  row: { flexDirection: 'row', gap: 6 },
  key: {
    flex: 1,
    height: 52,
    borderRadius: 9,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.28,
    shadowRadius: 0,
    shadowOffset: { width: 0, height: 1 },
  },
  keyPressed: { backgroundColor: '#C9CACF' },
  deletePressed: { backgroundColor: 'rgba(0,0,0,0.08)', borderRadius: 9 },
  digit: { fontSize: 26, fontWeight: '400', color: '#111214', lineHeight: 30 },
  letters: { fontSize: 10, fontWeight: '700', letterSpacing: 2, color: '#111214', marginTop: -2 },
  spacer: { flex: 1, height: 52 },
  center: { alignItems: 'center', justifyContent: 'center' },
});
