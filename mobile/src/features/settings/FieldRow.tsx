/**
 * A labelled text field inside an inset group (iOS Settings style: label left, field right). Optional secure entry
 * with a Show/Hide toggle. Hairline above every row but the first, aligned with the text like GroupedRow.
 */
import { useState, type ReactNode, type Ref } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputInstance, type TextInputProps } from 'react-native';
import { colors, layout, type } from '@/shared/tokens';
import { TEXT_COLORS } from '@/core/ui/textColors';

export interface FieldRowProps {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  first?: boolean;
  /** Hidden characters with a Show/Hide toggle once something is typed. */
  secure?: boolean;
  /** Marks the field as having a problem (red label). */
  invalid?: boolean;
  editable?: boolean;
  keyboardType?: TextInputProps['keyboardType'];
  returnKeyType?: TextInputProps['returnKeyType'];
  /** e.g. "submit" so Next can move focus to the following field without dropping the keyboard. */
  submitBehavior?: TextInputProps['submitBehavior'];
  onSubmitEditing?: () => void;
  /** The TextInput, so the screen can move focus here. */
  inputRef?: Ref<TextInputInstance>;
  onBlur?: () => void;
  accessibilityHint?: string;
  trailing?: ReactNode;
  testID?: string;
}

export function FieldRow({
  label,
  value,
  onChangeText,
  placeholder,
  first = false,
  secure = false,
  invalid = false,
  editable = true,
  keyboardType = 'default',
  returnKeyType = 'done',
  submitBehavior,
  onSubmitEditing,
  inputRef,
  onBlur,
  accessibilityHint,
  trailing,
  testID,
}: FieldRowProps) {
  const [revealed, setRevealed] = useState(false);
  const hidden = secure && !revealed;
  return (
    <View style={styles.row}>
      {!first ? <View style={styles.separator} /> : null}
      <Text style={[styles.label, invalid && styles.invalid]} numberOfLines={1} importantForAccessibility="no" accessibilityElementsHidden>
        {label}
      </Text>
      <TextInput
        ref={inputRef}
        style={styles.input}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.text3}
        secureTextEntry={hidden}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        // "none": a Bark key isn't a password — keep iOS from offering to save it in the keychain.
        textContentType="none"
        keyboardType={keyboardType}
        returnKeyType={returnKeyType}
        submitBehavior={submitBehavior}
        onSubmitEditing={onSubmitEditing}
        onBlur={onBlur}
        editable={editable}
        clearButtonMode={secure ? 'never' : 'while-editing'}
        accessibilityLabel={invalid ? `${label}, needs fixing` : label}
        accessibilityHint={accessibilityHint}
        testID={testID}
      />
      {secure && value ? (
        <Pressable
          onPress={() => setRevealed((r) => !r)}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={revealed ? `Hide ${label}` : `Show ${label}`}
          testID={testID ? `${testID}-reveal` : undefined}
          style={({ pressed }) => [styles.reveal, pressed && styles.pressed]}
        >
          <Text style={styles.revealText}>{revealed ? 'Hide' : 'Show'}</Text>
        </Pressable>
      ) : null}
      {trailing}
    </View>
  );
}

const LABEL_WIDTH = 96;

const styles = StyleSheet.create({
  row: { minHeight: layout.groupRowHeight, flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 14, gap: 10 },
  separator: { position: 'absolute', top: 0, right: 0, left: 16, height: StyleSheet.hairlineWidth, backgroundColor: colors.hairline },
  label: { width: LABEL_WIDTH, fontSize: 17, fontWeight: '400', letterSpacing: -0.3, color: colors.text },
  invalid: { color: TEXT_COLORS.red },
  input: { flex: 1, fontSize: 17, letterSpacing: -0.2, color: colors.text, paddingVertical: 14, minHeight: layout.groupRowHeight },
  reveal: { paddingHorizontal: 4, paddingVertical: 4 },
  pressed: { opacity: 0.5 },
  revealText: { ...type.secondary, fontWeight: '500', color: colors.text2 },
});
