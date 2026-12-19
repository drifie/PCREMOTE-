/**
 * Six code cells under ONE invisible number-pad TextInput (design: v2-00-first-run.jpg, middle).
 * The input owns typing, paste and iOS one-time-code autofill; the cells only draw it: filled cells on the
 * warm fill, the next cell white with a cobalt ring and caret. A wrong code shakes the row.
 * The input lies over the whole row, so a tap focuses it, a long press opens the system Paste menu, and VoiceOver
 * finds ONE control ("Pairing code, 3 of 6 digits entered") while the drawn cells are hidden from it.
 * No maxLength: iOS would cut a pasted "482 913" to "482 91" before the clean-up; sanitizeCode caps at 6 digits.
 */
import { useEffect, useImperativeHandle, useRef, useState, type ComponentRef, type Ref } from 'react';
import { Animated, Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius } from '@/shared/tokens';
import { CODE_LENGTH } from './logic';

export interface CodeCellsProps {
  code: string;
  onChange: (code: string) => void;
  /** Draw the active-cell ring (the input has focus, or a keypad is on screen). */
  active: boolean;
  onFocus?: () => void;
  onBlur?: () => void;
  /** Pairing / locked: no active ring, typing is ignored by the owner (the keyboard stays up). */
  disabled?: boolean;
  /** Bump to shake (wrong code). */
  shake?: number;
  autoFocus?: boolean;
  ref?: Ref<CodeCellsHandle>;
}

export interface CodeCellsHandle {
  focus(): void;
}

export function CodeCells({ code, onChange, active, onFocus, onBlur, disabled = false, shake = 0, autoFocus = true, ref }: CodeCellsProps) {
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const [offset] = useState(() => new Animated.Value(0));
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }), []);

  useEffect(() => {
    if (!shake) return;
    offset.setValue(0);
    Animated.sequence(
      [12, -10, 8, -6, 3, 0].map((toValue) => Animated.timing(offset, { toValue, duration: 55, useNativeDriver: Platform.OS !== 'web' })),
    ).start();
  }, [shake, offset]);

  const current = Math.min(code.length, CODE_LENGTH - 1);
  const full = code.length >= CODE_LENGTH;

  return (
    <Animated.View style={[styles.wrap, { transform: [{ translateX: offset }] }]}>
      <View style={styles.row} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" testID="code-cells">
        {Array.from({ length: CODE_LENGTH }, (_, i) => {
          const digit = code[i];
          const isActive = active && !disabled && i === current && !full;
          return (
            <View key={i} style={[styles.cell, digit ? styles.filled : styles.empty, isActive && styles.active]} testID={`code-cell-${i}`}>
              {digit ? <Text style={styles.digit}>{digit}</Text> : isActive ? <View style={styles.caret} /> : null}
            </View>
          );
        })}
      </View>
      <TextInput
        ref={input}
        value={code}
        onChangeText={onChange}
        onFocus={onFocus}
        onBlur={onBlur}
        autoFocus={autoFocus}
        keyboardType="number-pad"
        inputMode="numeric"
        textContentType="oneTimeCode"
        autoComplete="one-time-code"
        caretHidden
        contextMenuHidden={false}
        accessibilityLabel="Pairing code"
        accessibilityHint={`${CODE_LENGTH} digits shown on your PC`}
        accessibilityValue={{ text: code ? `${code.length} of ${CODE_LENGTH} digits entered` : 'empty' }}
        style={styles.hidden}
        testID="code-input"
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignSelf: 'stretch' },
  row: { flexDirection: 'row', gap: 9 },
  cell: { flex: 1, height: 62, borderRadius: radius.card - 2, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: 'transparent' },
  filled: { backgroundColor: colors.fill },
  empty: { backgroundColor: 'rgba(236,235,230,0.75)' },
  active: { backgroundColor: colors.surface, borderColor: colors.accent },
  digit: { fontSize: 30, fontWeight: '500', color: colors.text, fontVariant: ['tabular-nums'] },
  caret: { width: 2, height: 30, borderRadius: 1, backgroundColor: colors.accent },
  // Covers the cells: takes taps, long-press paste and autofill, but is never seen. (opacity 0 views lose touches
  // on iOS, so 0.02 there; a web input keeps its clicks at 0 — and would show its focus ring at 0.02.)
  hidden: { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, opacity: Platform.OS === 'web' ? 0 : 0.02, color: 'transparent', backgroundColor: 'transparent', borderWidth: 0 },
});
