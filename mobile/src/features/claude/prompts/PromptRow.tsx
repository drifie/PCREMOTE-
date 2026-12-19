/**
 * A saved-prompt row: bold title, one grey line of the prompt (design v2-02, right). Swipe left for actions
 * (Delete; plus Edit in the picker, where a tap picks the prompt). VoiceOver gets the same actions in the rotor
 * (accessibilityActions on the row), since a swipe can't be reached there.
 */
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View, type AccessibilityActionEvent } from 'react-native';
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import { haptic, Icon, ListRow, type IconName } from '@/core/ui';
import { colors, layout } from '@/shared/tokens';
import type { Prompt } from '../types';

export interface PromptRowAction {
  key: string;
  label: string;
  icon: IconName;
  tone: 'destructive' | 'neutral';
  /** The swipe button (a deliberate gesture — acts at once). */
  onPress: (p: Prompt) => void;
  /** The VoiceOver rotor action, if it should differ (e.g. Delete asks first there). Default: onPress. */
  onAccessibilityPress?: (p: Prompt) => void;
}

export interface PromptRowProps {
  prompt: Prompt;
  onPress: (p: Prompt) => void;
  /** Long press (a shortcut; VoiceOver users get the actions from the rotor). */
  onLongPress?: (p: Prompt) => void;
  actions: PromptRowAction[];
  /** VoiceOver hint for the tap ("Edits the prompt" / "Uses this prompt"). */
  hint: string;
  separator?: boolean;
}

/** One line preview of the prompt text. */
export function promptPreview(p: Prompt): string {
  return p.text.replace(/\s+/g, ' ').trim();
}

export const PromptRow = memo(function PromptRow({ prompt, onPress, onLongPress, actions, hint, separator = true }: PromptRowProps) {
  const preview = promptPreview(prompt);
  const label = [prompt.title, preview, prompt.cwd ? `in ${prompt.cwd}` : null].filter(Boolean).join(', ');
  const onAccessibilityAction = (e: AccessibilityActionEvent) => {
    const name = e.nativeEvent.actionName;
    if (name === 'activate') return onPress(prompt);
    const a = actions.find((x) => x.key === name);
    if (a) (a.onAccessibilityPress ?? a.onPress)(prompt);
  };
  return (
    // One VoiceOver element per row: double tap = the row's tap, rotor = the swipe actions.
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityActions={[{ name: 'activate' }, ...actions.map((a) => ({ name: a.key, label: a.label }))]}
      onAccessibilityAction={onAccessibilityAction}
      testID={`prompt-row-a11y-${prompt.id}`}
    >
      <ReanimatedSwipeable
        friction={2}
        rightThreshold={40}
        overshootRight={false}
        onSwipeableWillOpen={() => haptic('selection')}
        renderRightActions={(_progress, _translation, methods) => (
          <View style={styles.actions}>
            {actions.map((a) => (
              <Pressable
                key={a.key}
                onPress={() => {
                  methods.close();
                  a.onPress(prompt);
                }}
                accessibilityRole="button"
                accessibilityLabel={`${a.label} ${prompt.title}`}
                testID={`prompt-${a.key}-${prompt.id}`}
                style={({ pressed }) => [styles.action, a.tone === 'destructive' ? styles.destructive : styles.neutral, pressed && styles.pressed]}
              >
                <Icon name={a.icon} size={19} color="#FFFFFF" weight="medium" />
                <Text style={styles.actionLabel}>{a.label}</Text>
              </Pressable>
            ))}
          </View>
        )}
      >
        <ListRow
          title={prompt.title}
          subtitle={preview}
          separator={separator}
          separatorInsetRight={layout.side}
          onPress={() => onPress(prompt)}
          onLongPress={onLongPress ? () => onLongPress(prompt) : undefined}
          accessibilityLabel={label}
          accessibilityHint={hint}
          testID={`prompt-row-${prompt.id}`}
        />
      </ReanimatedSwipeable>
    </View>
  );
});

const styles = StyleSheet.create({
  actions: { flexDirection: 'row' },
  action: { width: 78, alignItems: 'center', justifyContent: 'center', gap: 3 },
  destructive: { backgroundColor: colors.red },
  neutral: { backgroundColor: '#8E8E93' },
  pressed: { opacity: 0.8 },
  actionLabel: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
});
