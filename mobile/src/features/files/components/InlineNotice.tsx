/**
 * A quiet one-line problem note inside a list that still shows rows: "Couldn't refresh · Can't reach LAPTOP …"
 * with a cobalt "Try again". Used when a refresh fails over rows already on screen, and as the list footer when
 * the next page of a big folder fails to load.
 *
 * VoiceOver: the icon + text are one "alert" element and "Try again" is its own button next to it — a grouped
 * (accessible) wrapper would swallow the button, leaving no way to retry.
 */
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { errorMessage, Icon } from '@/core/ui';
import { colors, layout, radius, type } from '@/shared/tokens';
import { TEXT_COLORS } from '@/core/ui/textColors';

export interface InlineNoticeProps {
  title: string;
  error: unknown;
  pcName?: string | null;
  onRetry: () => void;
  retrying?: boolean;
  testID?: string;
}

export function InlineNotice({ title, error, pcName, onRetry, retrying = false, testID }: InlineNoticeProps) {
  const message = errorMessage(error, pcName);
  return (
    <View style={styles.wrap} testID={testID}>
      <View style={styles.main} accessible accessibilityRole="alert" accessibilityLabel={`${title}. ${message}`} testID={testID ? `${testID}-text` : undefined}>
        <Icon name="exclamationmark.triangle" size={16} color={colors.amber} style={styles.icon} />
        <View style={styles.body}>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.message} numberOfLines={3}>
            {message}
          </Text>
        </View>
      </View>
      {retrying ? (
        <ActivityIndicator color={colors.text3} style={styles.spinner} accessibilityLabel="Trying again" />
      ) : (
        <Pressable onPress={onRetry} accessibilityRole="button" accessibilityLabel="Try again" hitSlop={10} testID={testID ? `${testID}-retry` : undefined}>
          {({ pressed }) => <Text style={[styles.retry, pressed && styles.pressed]}>Try again</Text>}
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: layout.side,
    marginVertical: 8,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: radius.card,
    backgroundColor: colors.surface,
  },
  main: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  icon: { alignSelf: 'flex-start', marginTop: 2 },
  body: { flex: 1, gap: 1 },
  title: { ...type.secondary, fontWeight: '600', color: colors.text },
  message: { ...type.caption, color: colors.text2 },
  retry: { ...type.secondary, fontWeight: '600', color: TEXT_COLORS.accent },
  pressed: { opacity: 0.5 },
  spinner: { marginHorizontal: 12 },
});
