/**
 * Pairing step 1: the PC's address. Tailscale MagicDNS name or IP, port 7420 unless typed ("laptop:8080").
 * Continue → GET /api/health on that address (spinner in the button; plain-words error under the field).
 */
import { useEffect, useRef, type ComponentRef } from 'react';
import { Platform, StyleSheet, Text, TextInput, View, type TextStyle } from 'react-native';
import { colors, layout, radius, type } from '@/shared/tokens';
import { DEFAULT_PORT } from '../api/address';
import { Icon } from '../ui/Icon';
import { PillButton } from '../ui/PillButton';
import { InlineError, StepHeading } from './PairParts';

export interface AddressStepProps {
  address: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  checking: boolean;
  error: string | null;
}

export function AddressStep({ address, onChange, onSubmit, checking, error }: AddressStepProps) {
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    const t = setTimeout(() => input.current?.focus(), 350); // after the push animation, like iOS
    return () => clearTimeout(t);
  }, []);

  return (
    <View style={styles.flex}>
      <StepHeading title="Find your PC">
        <Text style={styles.subtitle}>Type its Tailscale name or IP address.</Text>
      </StepHeading>

      <View style={styles.body}>
        <View style={[styles.field, error ? styles.fieldError : null]}>
          <Icon name="desktopcomputer" size={20} color={colors.text2} />
          <TextInput
            ref={input}
            value={address}
            onChangeText={onChange}
            onSubmitEditing={onSubmit}
            editable={!checking}
            placeholder="laptop.tail1234.ts.net"
            placeholderTextColor={colors.text3}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            keyboardType="url"
            textContentType="URL"
            autoComplete="off"
            returnKeyType="go"
            clearButtonMode="while-editing"
            accessibilityLabel="PC address"
            accessibilityHint="Tailscale name or IP address of your PC"
            style={[styles.input, Platform.OS === 'web' && noOutline]}
            testID="address-input"
          />
        </View>
        {error ? (
          <InlineError text={error} testID="address-error" />
        ) : (
          <Text style={styles.caption}>
            {`Find it in the Tailscale app under Machines. Port ${DEFAULT_PORT} is used unless you add one, like laptop:8080.`}
          </Text>
        )}
      </View>

      <View style={styles.footer}>
        <PillButton title="Continue" onPress={onSubmit} loading={checking} disabled={!address.trim()} accessibilityLabel={checking ? 'Looking for your PC' : 'Continue'} testID="continue" />
      </View>
    </View>
  );
}

/** The field's white capsule is the focus affordance; the browser's focus ring would draw a second box. */
const noOutline = { outlineStyle: 'none' } as unknown as TextStyle;

const styles = StyleSheet.create({
  flex: { flex: 1 },
  subtitle: { fontSize: 16, lineHeight: 22, color: colors.text2 },
  body: { paddingHorizontal: layout.side, paddingTop: 28, gap: 10 },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    height: 56,
    paddingLeft: 16,
    paddingRight: 8,
    borderRadius: radius.card,
    backgroundColor: colors.surface,
    borderWidth: 1.5,
    borderColor: 'transparent',
  },
  fieldError: { borderColor: colors.red },
  input: { flex: 1, height: '100%', fontSize: 17, color: colors.text },
  caption: { ...type.caption, color: colors.text3, paddingHorizontal: 2 },
  footer: { marginTop: 'auto', paddingHorizontal: 24, paddingBottom: 12, paddingTop: 12 },
});
