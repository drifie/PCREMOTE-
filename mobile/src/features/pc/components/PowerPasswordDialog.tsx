/**
 * Password prompt for the built-in Restart PC / Shutdown PC actions. The code is 4 digits (0561);
 * a wrong code keeps the dialog open with an inline error and clears the field.
 */
import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius } from '@/shared/tokens';
import type { PcAction } from '../types';

export interface PowerPasswordDialogProps {
  action: PcAction | null;
  error: boolean;
  onCancel: () => void;
  /** Resolves false when the password was wrong (the dialog stays open). */
  onSubmit: (password: string) => void | boolean | Promise<void | boolean>;
}

type SubmitFn = PowerPasswordDialogProps['onSubmit'];

export function PowerPasswordDialog({ action, error, onCancel, onSubmit }: PowerPasswordDialogProps) {
  return (
    <Modal visible={!!action} transparent animationType="fade" onRequestClose={onCancel} statusBarTranslucent>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onCancel} accessibilityLabel="Close password dialog" />
        {action ? <DialogCard key={action.id} action={action} error={error} onCancel={onCancel} onSubmit={onSubmit} /> : null}
      </View>
    </Modal>
  );
}

function DialogCard({ action, error, onCancel, onSubmit }: { action: PcAction; error: boolean; onCancel: () => void; onSubmit: SubmitFn }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const isRestart = action.id === 'restart';
  const confirmLabel = isRestart ? 'Restart PC' : 'Shutdown PC';

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 80);
    return () => clearTimeout(timer);
  }, []);

  const submit = async () => {
    if (busy || value.length === 0) return;
    setBusy(true);
    try {
      const ok = await onSubmit(value);
      if (ok === false) {
        setValue('');
        inputRef.current?.focus();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.card} testID="power-password-dialog" accessibilityViewIsModal>
      <Text style={styles.title}>{isRestart ? 'Restart PC?' : 'Shutdown PC?'}</Text>
      <Text style={styles.message}>
        {isRestart
          ? 'Enter the password to restart the PC. Anything unsaved will be closed.'
          : 'Enter the password to shut down the PC. Anything unsaved will be closed.'}
      </Text>
      <TextInput
        ref={inputRef}
        style={[styles.input, error ? styles.inputError : null]}
        value={value}
        onChangeText={(t) => setValue(t.replace(/[^0-9]/g, '').slice(0, 4))}
        placeholder="••••"
        placeholderTextColor={colors.glyph}
        keyboardType="number-pad"
        secureTextEntry
        maxLength={4}
        textAlign="center"
        autoFocus
        returnKeyType="done"
        onSubmitEditing={() => void submit()}
        editable={!busy}
        accessibilityLabel="Password"
        testID="power-password-input"
      />
      {error ? (
        <Text style={styles.error} testID="power-password-error">
          Incorrect password. Try again.
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Pressable
          onPress={onCancel}
          accessibilityRole="button"
          testID="power-password-cancel"
          style={({ pressed }) => [styles.button, styles.cancel, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Text style={styles.cancelText}>Cancel</Text>
        </Pressable>
        <Pressable
          onPress={() => void submit()}
          disabled={busy || value.length === 0}
          accessibilityRole="button"
          accessibilityState={{ disabled: busy || value.length === 0, busy }}
          testID="power-password-submit"
          style={({ pressed }) => [styles.button, styles.confirm, { opacity: busy || value.length === 0 ? 0.4 : pressed ? 0.7 : 1 }]}
        >
          <Text style={styles.confirmText}>{confirmLabel}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: colors.scrim },
  card: {
    width: '100%',
    maxWidth: 360,
    borderRadius: radius.panel,
    backgroundColor: colors.surface,
    paddingHorizontal: 22,
    paddingTop: 24,
    paddingBottom: 20,
    shadowColor: '#000',
    shadowOpacity: 0.22,
    shadowRadius: 30,
    shadowOffset: { width: 0, height: 14 },
    elevation: 12,
  },
  title: { fontSize: 20, fontWeight: '700', letterSpacing: -0.3, color: colors.text, textAlign: 'center' },
  message: { fontSize: 14, lineHeight: 19, color: colors.text2, textAlign: 'center', marginTop: 8 },
  input: {
    marginTop: 18,
    height: 56,
    borderRadius: radius.card,
    backgroundColor: colors.fill,
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: 10,
    color: colors.text,
    paddingHorizontal: 12,
  },
  inputError: { backgroundColor: 'rgba(220,38,38,0.10)' },
  error: { fontSize: 13, lineHeight: 18, fontWeight: '600', color: colors.red, textAlign: 'center', marginTop: 8 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 20 },
  button: { flex: 1, height: 46, borderRadius: radius.button, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  cancel: { backgroundColor: colors.fill },
  cancelText: { fontSize: 15, fontWeight: '600', color: colors.text },
  confirm: { backgroundColor: colors.red },
  confirmText: { fontSize: 15, fontWeight: '600', color: '#FFFFFF' },
});
