/**
 * Control-mode keyboard sheet: type text on the PC, or send whole keys /
 * shortcuts (Enter, arrows, Ctrl+C/V/A, Win…). Sends go to POST /api/pc/input
 * through the callbacks ScreenPeek wires to usePcInput.
 */
import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Icon } from '@/core/ui';
import { colors, layout, radius } from '@/shared/tokens';

export interface ControlKeyboardProps {
  visible: boolean;
  onClose: () => void;
  onSendText: (text: string) => void;
  onSendKey: (key: string) => void;
  onSendKeys: (keys: string[]) => void;
}

interface QuickKey {
  label: string;
  key?: string;
  keys?: string[];
  testID: string;
}

const QUICK_KEYS: QuickKey[] = [
  { label: 'Esc', key: 'VK_ESCAPE', testID: 'peek-key-esc' },
  { label: 'Tab', key: 'VK_TAB', testID: 'peek-key-tab' },
  { label: 'Enter', key: 'VK_RETURN', testID: 'peek-key-enter' },
  { label: '⌫', key: 'VK_BACK', testID: 'peek-key-backspace' },
  { label: '←', key: 'VK_LEFT', testID: 'peek-key-left' },
  { label: '↑', key: 'VK_UP', testID: 'peek-key-up' },
  { label: '↓', key: 'VK_DOWN', testID: 'peek-key-down' },
  { label: '→', key: 'VK_RIGHT', testID: 'peek-key-right' },
  { label: 'Ctrl+C', keys: ['VK_CONTROL', 'C'], testID: 'peek-key-copy' },
  { label: 'Ctrl+V', keys: ['VK_CONTROL', 'V'], testID: 'peek-key-paste' },
  { label: 'Ctrl+A', keys: ['VK_CONTROL', 'A'], testID: 'peek-key-selectall' },
  { label: 'Win', key: 'VK_LWIN', testID: 'peek-key-win' },
];

export function ControlKeyboard({ visible, onClose, onSendText, onSendKey, onSendKeys }: ControlKeyboardProps) {
  const [text, setText] = useState('');

  const send = () => {
    const value = text;
    if (!value) return;
    onSendText(value);
    setText('');
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close keyboard" />
        <View style={styles.sheet} testID="peek-keyboard-sheet" accessibilityViewIsModal>
          <View style={styles.header}>
            <Text style={styles.title}>Type on the PC</Text>
            <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close keyboard" testID="peek-keyboard-close" hitSlop={8} style={({ pressed }) => pressed && { opacity: 0.6 }}>
              <Icon name="xmark" size={18} color={colors.text2} weight="semibold" />
            </Pressable>
          </View>
          <View style={styles.row}>
            <TextInput
              style={styles.input}
              value={text}
              onChangeText={setText}
              placeholder="Type here, then Send…"
              placeholderTextColor={colors.text3}
              returnKeyType="send"
              onSubmitEditing={send}
              autoFocus
              accessibilityLabel="Text to type on the PC"
              testID="peek-keyboard-input"
            />
            <Pressable
              onPress={send}
              disabled={!text}
              accessibilityRole="button"
              accessibilityLabel="Send text to the PC"
              accessibilityState={{ disabled: !text }}
              testID="peek-keyboard-send"
              style={({ pressed }) => [styles.send, { opacity: !text ? 0.4 : pressed ? 0.7 : 1 }]}
            >
              <Text style={styles.sendText}>Send</Text>
            </Pressable>
          </View>
          <View style={styles.keys}>
            {QUICK_KEYS.map((k) => (
              <Pressable
                key={k.testID}
                onPress={() => {
                  if (k.keys) onSendKeys(k.keys);
                  else if (k.key) onSendKey(k.key);
                }}
                accessibilityRole="button"
                accessibilityLabel={k.label}
                testID={k.testID}
                style={({ pressed }) => [styles.keyBtn, pressed && { opacity: 0.6 }]}
              >
                <Text style={styles.keyText}>{k.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: colors.scrim },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.panel,
    borderTopRightRadius: radius.panel,
    paddingHorizontal: layout.side,
    paddingTop: 18,
    paddingBottom: 26,
    gap: 14,
  },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 17, fontWeight: '700', letterSpacing: -0.2, color: colors.text },
  row: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  input: {
    flex: 1,
    height: 48,
    borderRadius: radius.card,
    backgroundColor: colors.fill,
    paddingHorizontal: 14,
    fontSize: 16,
    color: colors.text,
  },
  send: { height: 48, paddingHorizontal: 20, borderRadius: radius.button, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
  sendText: { fontSize: 15, fontWeight: '600', color: '#FFFFFF' },
  keys: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  keyBtn: { height: 42, minWidth: 56, paddingHorizontal: 12, borderRadius: radius.card, backgroundColor: colors.fill, alignItems: 'center', justifyContent: 'center' },
  keyText: { fontSize: 15, fontWeight: '600', color: colors.text },
});
