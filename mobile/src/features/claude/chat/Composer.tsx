/**
 * The message composer: a raised white capsule at the bottom — photo button, a growing text field, and the cobalt
 * send button (the screen's one primary action; grey until there's something to send). Attached photos sit inside
 * the capsule above the field (`top`), like Messages.
 */
import type { ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { haptic, Icon } from '@/core/ui';
import { colors, layout, shadow } from '@/shared/tokens';

/** Server limit for one message (prompts/types.ts TEXT_MAX_CHARS). */
export const MESSAGE_MAX = 50_000;

export interface ComposerProps {
  value: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  /** Bottom padding (home indicator when the keyboard is down). */
  bottomInset: number;
  /** Photo picker. Without it the button is shown but disabled. */
  onAttach?: () => void;
  /** The photo button is disabled (e.g. 10 photos already attached). */
  attachDisabled?: boolean;
  /** Override "has text" — e.g. photos alone may be sent; uploads in flight block sending. */
  canSend?: boolean;
  /** Shown inside the capsule above the field (the attached photos). */
  top?: ReactNode;
  placeholder?: string;
}

/** Web screenshots only: no browser focus ring on text fields (iOS has none). */
const NO_OUTLINE = Platform.OS === 'web' ? ({ outlineStyle: 'none', outlineWidth: 0 } as object) : {};
/** Web: a <textarea> starts at 2 rows; iOS grows the field from one line by itself (numberOfLines would cap it there). */
const WEB_ONE_ROW = Platform.OS === 'web' ? { numberOfLines: 1 } : {};

export function Composer({ value, onChangeText, onSend, bottomInset, onAttach, attachDisabled = false, canSend: canSendProp, top, placeholder = 'Message Claude' }: ComposerProps) {
  const canSend = canSendProp ?? value.trim().length > 0;
  const attachOff = !onAttach || attachDisabled;
  return (
    <View style={[styles.bar, { paddingBottom: bottomInset + 8 }]} testID="composer">
      <View style={[styles.capsule, top ? styles.capsuleWithTop : null]}>
        {top ? <View style={styles.top}>{top}</View> : null}
        <View style={styles.row}>
          <Pressable
            onPress={onAttach}
            disabled={attachOff}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Attach a photo"
            accessibilityState={{ disabled: attachOff }}
            testID="composer-photo"
            style={({ pressed }) => [styles.side, { opacity: attachOff ? 0.45 : pressed ? 0.6 : 1 }]}
          >
            <Icon name="photo" size={20} color={colors.text2} />
          </Pressable>
          <TextInput
            value={value}
            onChangeText={onChangeText}
            placeholder={placeholder}
            placeholderTextColor={colors.text3}
            multiline
            {...WEB_ONE_ROW}
            maxLength={MESSAGE_MAX}
            style={styles.input}
            accessibilityLabel="Message"
            testID="composer-input"
          />
          <Pressable
            onPress={() => {
              if (!canSend) return;
              haptic('light');
              onSend();
            }}
            disabled={!canSend}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Send"
            accessibilityState={{ disabled: !canSend }}
            testID="composer-send"
            style={({ pressed }) => [styles.send, canSend ? styles.sendOn : styles.sendOff, pressed && styles.pressed]}
          >
            <Icon name="arrow.up" size={17} color={canSend ? '#FFFFFF' : colors.text3} weight="bold" />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { paddingHorizontal: layout.side - 8, paddingTop: 8, backgroundColor: colors.canvas },
  capsule: {
    ...shadow.glass,
    minHeight: 50,
    borderRadius: 25,
    backgroundColor: colors.surface,
    paddingHorizontal: 7,
    paddingVertical: 7,
  },
  capsuleWithTop: { borderRadius: 22, paddingTop: 6 },
  top: { paddingLeft: 5, paddingBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: 4 },
  side: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  input: { ...NO_OUTLINE, flex: 1, fontSize: 16, lineHeight: 21, color: colors.text, maxHeight: 132, minHeight: 36, paddingTop: 8, paddingBottom: 7, paddingHorizontal: 2 },
  send: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  sendOn: { backgroundColor: colors.accent },
  sendOff: { backgroundColor: colors.fill },
  pressed: { opacity: 0.75, transform: [{ scale: 0.94 }] },
});
